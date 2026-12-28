var cur = "",
  all = [],
  ct = null,
  vPath = "";
var selMode = false,
  selected = new Set();
var moveDest = "",
  moveItems = [],
  _moveCrumb = "";
var driveLabel = "D:";
var _allDrives = [];
var _nav = false,
  _navSeq = 0,
  _listCtl = null;
var _zipping = false;
var _uploading = false;
var _viewerPop = false;
var _navIndex = 0,
  _navWant = null,
  _moveHist = false,
  _renameHist = false;

sessionStorage.removeItem("leo_token");
function handle401() {
  location.replace("/login");
}
window.addEventListener("pageshow", function (e) {
  if (e.persisted)
    apiFetch(api("/api/ping"), { cache: "no-store" }).catch(function () {});
});

var leoAnalyzer = (function () {
  var probes,
    elements,
    expires,
    lastScan,
    lastEnd,
    drive,
    samples,
    slowUntil,
    failedUntil,
    mediaError;
  function reset() {
    probes = Object.create(null);
    elements = {};
    expires = Date.now() + 900000;
    drive = driveLabel;
    resetLink();
  }
  function resetLink() {
    lastScan = -Infinity;
    lastEnd = window.performance && performance.now ? performance.now() : 0;
    samples = [];
    slowUntil = failedUntil = 0;
    mediaError = null;
  }
  function current() {
    if (drive !== driveLabel || Date.now() >= expires) reset();
  }
  function probe(kind, type) {
    var key = kind + "/" + type;
    if (key in probes) return probes[key];
    var result = "u";
    try {
      var el =
        elements[kind] || (elements[kind] = document.createElement(kind));
      var answer = el.canPlayType(type);
      if (answer === "probably") result = "p";
      else if (answer === "maybe") result = "m";
      else if (answer === "") result = "n";
    } catch (_) {}
    probes[key] = result;
    return result;
  }
  var aliases = {
    wav: ["audio/wav", "audio/x-wav", "audio/wave"],
    wave: ["audio/wav", "audio/x-wav", "audio/wave"],
    bwf: ["audio/wav", "audio/x-wav", "audio/wave"],
    aif: ["audio/aiff", "audio/x-aiff"],
    aiff: ["audio/aiff", "audio/x-aiff"],
    aifc: ["audio/aiff", "audio/x-aiff"],
    flac: ["audio/flac", "audio/x-flac"],
    m4a: ["audio/mp4", "audio/x-m4a"],
    m4v: ["video/mp4", "video/x-m4v"],
  };
  function mediaQuery(path) {
    current();
    if (
      mediaError &&
      mediaError.path === path &&
      Date.now() < mediaError.until &&
      (mediaError.code === 3 || mediaError.code === 4)
    )
      return "";
    var types = aliases[String(path).split(".").pop().toLowerCase()];
    if (!Array.isArray(types)) return "";
    var kind = types[0].split("/")[0];
    if (probe(kind, types[0]) !== "n") return "";
    for (var i = 1; i < types.length; i++) {
      if (probe(kind, types[i]) === "p")
        return "&leo_mime=" + encodeURIComponent(types[i]);
    }
    return "";
  }
  function capabilityHeaders(path) {
    current();
    var types = /\.webm$/i.test(path)
      ? ["opus", "vorbis"]
      : /\.(mp4|m4v)$/i.test(path)
        ? ["mp4a.40.2", "ac-3", "ec-3", "alac"]
        : [];
    var base = types.length === 2 ? "video/webm" : "video/mp4";
    var hints = types
      .map(function (c) {
        return probe("video", base + '; codecs="' + c + '"');
      })
      .join("");
    var prepared = probe("audio", 'audio/ogg; codecs="opus"');
    var profiles = ["mp4a.40.1", "mp4a.40.5", "mp4a.40.29"]
      .map(function (codec) {
        return probe("audio", 'audio/mp4; codecs="' + codec + '"');
      })
      .join("");
    var reference =
      types.length === 2
        ? 'video/webm; codecs="vp8"'
        : types.length === 4
          ? 'video/mp4; codecs="avc1.42E01E"'
          : "";
    var mse = window.MediaSource,
      mseAPI = !!(mse && typeof mse.isTypeSupported === "function");
    var mseKey = "mse/" + reference;
    if (reference && !(mseKey in probes)) {
      try {
        probes[mseKey] = mseAPI
          ? mse.isTypeSupported(reference)
            ? "1"
            : "0"
          : "u";
      } catch (_) {
        probes[mseKey] = "u";
      }
    }
    var nativeVideo = reference ? probe("video", reference) : "u";
    var video = elements.video;
    return {
      "X-Leo-Audio-Probe": hints || "u",
      "X-Leo-Prepared-Audio": prepared,
      "X-Leo-AAC-Profiles": profiles,
      "X-Leo-MSE": mseAPI ? "1" : "0",
      "X-Leo-Video-Probe": nativeVideo,
      "X-Leo-MSE-Type": (reference && probes[mseKey]) || "u",
      "X-Leo-VTT-Cue": typeof window.VTTCue === "function" ? "1" : "0",
      "X-Leo-TextTracks": video ? ("textTracks" in video ? "1" : "0") : "u",
      "X-Leo-Media-Error":
        mediaError && mediaError.path === path && Date.now() < mediaError.until
          ? String(mediaError.code)
          : "0",
    };
  }
  function sampleTransfers(now) {
    var perf = window.performance;
    if (!perf || !perf.getEntriesByType || !perf.now || now - lastScan < 3000)
      return;
    lastScan = now;
    var entries = perf.getEntriesByType("resource").slice(-32);
    var newest = lastEnd,
      fresh = [];
    entries.forEach(function (e) {
      if (
        !(
          e.responseEnd > lastEnd &&
          e.responseEnd >= perf.now() - 60000 &&
          e.transferSize >= e.encodedBodySize &&
          !e.workerStart &&
          e.deliveryType !== "cache" &&
          (!e.responseStatus ||
            e.responseStatus === 200 ||
            e.responseStatus === 206) &&
          e.encodedBodySize >= 65536 &&
          e.responseStart > 0 &&
          e.responseEnd > e.responseStart
        )
      )
        return;
      var url = new URL(e.name, location.href);
      if (
        url.origin !== location.origin ||
        !/^\/api\/(view|preview)$/.test(url.pathname)
      )
        return;
      fresh.push({
        end: e.responseEnd,
        rate: (e.encodedBodySize * 1000) / (e.responseEnd - e.responseStart),
      });
      newest = Math.max(newest, e.responseEnd);
    });
    lastEnd = newest;
    samples = samples
      .concat(
        fresh.sort(function (a, b) {
          return a.end - b.end;
        }),
      )
      .filter(function (e) {
        return e.end >= perf.now() - 60000;
      })
      .slice(-3);
    if (
      fresh.length &&
      samples.filter(function (e) {
        return e.rate < 524288;
      }).length >= 2
    )
      slowUntil = now + 30000;
  }
  function previewHeaders() {
    current();
    var state = "unknown",
      now = Date.now();
    try {
      if (!_hbOk || _hbFail >= 2) failedUntil = now + 30000;
      if (_uploading || _zipping) state = "active-transfer";
      else if (now < failedUntil) state = "unstable";
      else if (navigator.connection && navigator.connection.saveData)
        state = "save-data";
      else {
        sampleTransfers(now);
        if (now < slowUntil) state = "slow";
        else if (
          samples.filter(function (e) {
            return e.rate >= 1048576;
          }).length >= 2
        )
          state = "ready";
      }
    } catch (_) {}
    return { "X-Leo-Preview-Intent": "neighbor", "X-Leo-Link": state };
  }
  reset();
  window.addEventListener("online", resetLink);
  window.addEventListener("offline", resetLink);
  window.addEventListener("pageshow", function (e) {
    if (e.persisted) reset();
  });
  if (navigator.connection && navigator.connection.addEventListener)
    navigator.connection.addEventListener("change", resetLink);
  document.addEventListener(
    "error",
    function (e) {
      var el = e.target;
      if (!el || !/^(AUDIO|VIDEO)$/.test(el.tagName) || !el.error) return;
      try {
        var url = new URL(el.currentSrc, location.href);
        if (
          url.origin !== location.origin ||
          !/^\/api\/(view|vastream)$/.test(url.pathname)
        )
          return;
        current();
        mediaError = {
          path: url.searchParams.get("path"),
          code: el.error.code,
          until: Date.now() + 30000,
        };
        if (el.error.code === 2) failedUntil = mediaError.until;
      } catch (_) {}
    },
    true,
  );
  return {
    mediaQuery: mediaQuery,
    capabilityHeaders: capabilityHeaders,
    previewHeaders: previewHeaders,
  };
})();

function apiFetch(url, opts) {
  opts = opts || {};
  opts.headers = opts.headers || {};
  opts.headers["X-Leo-Request"] = "1";
  return fetch(url, opts).then(
    function (r) {
      _lastOk = Date.now();
      if (r.status === 401) {
        handle401();
        throw new Error("Unauthorized");
      }
      return r;
    },
    function (e) {
      if (e && e.name !== "AbortError") hbCheck();
      throw e;
    },
  );
}

function logout() {
  apiFetch(api("/api/logout"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  })
    .then(function (r) {
      if (!r.ok) throw new Error();
      location.replace("/login");
    })
    .catch(function () {
      alert("Logout was not confirmed. Reconnect and try again.");
    });
}

window.addEventListener("beforeunload", function (e) {
  if (_zipping || _uploading) {
    e.preventDefault();
    e.returnValue = _uploading
      ? "Upload is in progress. Leaving will cancel it."
      : "Zipping is in progress. Leaving will cancel it.";
    return e.returnValue;
  }
});

function shortName(n) {
  n = String(n);
  return n.length > 28 ? n.slice(0, 17) + "\u2026" + n.slice(-9) : n;
}
function failDetail(errors, why) {
  var tally = {},
    order = [];
  errors.forEach(function (p) {
    var rs = (why && why[p]) || "Unknown error";
    if (!tally[rs]) {
      tally[rs] = 0;
      order.push(rs);
    }
    tally[rs]++;
  });
  if (errors.length === 1)
    return (
      "\u201c" +
      shortName(errors[0].split("/").pop()) +
      "\u201d: " +
      order[0] +
      "."
    );
  if (order.length === 1) return order[0] + ".";
  return (
    order
      .map(function (rs) {
        return tally[rs] + " \u00d7 " + rs;
      })
      .join("; ") + "."
  );
}
function cnt(n, w, p) {
  return n + " " + (n === 1 ? w : p || w + "s");
}

function itemAt(fp) {
  var nm = fp.split("/").pop();
  for (var i = 0; i < all.length; i++) if (all[i].name === nm) return all[i];
  return null;
}
function protBlock(paths, verb) {
  var blocked = {},
    bad = [];
  paths.forEach(function (p) {
    var it = itemAt(p);
    if (it && it.prot) {
      blocked[p] = it.prot;
      bad.push(p);
    }
  });
  if (bad.length) guardToast({ bad: bad, blocked: blocked }, verb);
  return bad.length > 0;
}
async function guardCheck(paths, op, remote) {
  var blocked = {},
    rest = [];
  paths.forEach(function (p) {
    var it = remote ? null : itemAt(p);
    if (it && it.prot) blocked[p] = it.prot;
    else rest.push(p);
  });
  if (rest.length) {
    try {
      var d = await (
        await apiFetch(api("/api/guard"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ items: rest, op: op || "" }),
        })
      ).json();
      var b = (d && d.blocked) || {};
      Object.keys(b).forEach(function (k) {
        blocked[k] = b[k];
      });
    } catch (e) {}
  }
  return {
    blocked: blocked,
    bad: paths.filter(function (p) {
      return blocked[p];
    }),
    ok: paths.filter(function (p) {
      return !blocked[p];
    }),
  };
}
function guardToast(g, verb) {
  toast(
    "Can\u2019t " +
      verb +
      " " +
      (g.bad.length === 1 ? "" : cnt(g.bad.length, "item") + ". ") +
      failDetail(g.bad, g.blocked),
    "er",
    { ms: 4500, wrap: true },
  );
}
function deselectPaths(paths) {
  paths.forEach(function (p) {
    selected.delete(p);
    var card = document.querySelector('[data-path="' + CSS.escape(p) + '"]');
    if (card) card.classList.remove("selected");
  });
  updateSelbar();
}
var curLocked = "",
  _lockedShown = false;
function lockedNote(reason, quiet) {
  curLocked = reason || "";
  if (!reason || quiet || _lockedShown) return;
  _lockedShown = true;
  toast(reason + ". Nothing in here can be changed.", "warn", {
    icon: "bi-exclamation-triangle",
    wrap: true,
    ms: 3800,
  });
}
function lockedBlock() {
  if (!curLocked) return false;
  toast("Can\u2019t add anything here. " + curLocked, "er", {
    wrap: true,
    ms: 4000,
  });
  return true;
}
function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
var drivePin = "";
var _NOPIN = /^\/api\/(setdrive|drives|login|logout|ping|myip|info)(\?|$)/;
function api(p, drv) {
  var u = location.protocol + "//" + location.host + p;
  if (p.indexOf("/api/") === 0 && !_NOPIN.test(p)) {
    var d = drv === undefined ? drivePin : drv;
    if (d)
      u += (p.indexOf("?") < 0 ? "?" : "&") + "drive=" + encodeURIComponent(d);
  }
  return u;
}
function wait(ms) {
  return new Promise(function (r) {
    setTimeout(r, ms);
  });
}

var _hbOk = true,
  _hbInterval = null,
  _hbFly = 0,
  _lastOk = Date.now();
var _HB_TIMEOUT = 5000;
var _hbFail = 0,
  _hbTick = Date.now();
function hbSilence() {
  return _uploading || _zipping ? 30000 : 7000;
}

function hbMsg() {
  var m = document.getElementById("offline-msg");
  if (m)
    m.textContent =
      "Connection lost — can’t reach the host PC. Check that Project Leo is running and both devices are on the same network.";
}
var _bnT = 0;
function bnHost() {
  var f = typeof vwFsEl === "function" ? vwFsEl() : null,
    host = document.body;
  if (
    f &&
    f.nodeType === 1 &&
    !/^(VIDEO|IMG|CANVAS|IFRAME|AUDIO)$/.test(f.tagName)
  )
    host = f;
  return host;
}
function bnPlace() {
  var b = document.getElementById("offline-banner");
  if (!b) return;
  var host = bnHost();
  if (b.parentNode !== host) {
    var open =
      b.classList.contains("show") && b.matches && b.matches(":popover-open");
    host.appendChild(b);
    if (open) {
      try {
        b.hidePopover();
      } catch (e) {}
    }
  }
  var v = document.getElementById("viewer"),
    top;
  if (vwFsEl && vwFsEl()) top = 0;
  else if (v && v.classList.contains("show")) {
    var h = document.getElementById("vhdr");
    top = h ? Math.max(0, Math.round(h.getBoundingClientRect().bottom)) : 0;
  } else top = 52;
  b.style.top =
    "calc(" +
    top +
    "px + " +
    (top === 52
      ? "env(safe-area-inset-top, 0px)"
      : vwFsEl && vwFsEl()
        ? "env(safe-area-inset-top, 0px)"
        : "0px") +
    ")";
  if (b.classList.contains("show")) bnTop(b);
  bnSpace();
}
function bnTop(b) {
  try {
    if (b.showPopover) {
      if (b.matches(":popover-open")) b.hidePopover();
      b.showPopover();
    }
  } catch (e) {}
  var c = document.getElementById("tc");
  if (c && c.children.length && typeof topLayer === "function") topLayer(c);
}
function bnSpace() {
  var b = document.getElementById("offline-banner"),
    r = document.documentElement;
  var on = b && b.classList.contains("show") && !b.classList.contains("hide");
  r.style.setProperty("--bn-h", on ? b.offsetHeight + 8 + "px" : "0px");
}
function bnToggle(off) {
  var b = document.getElementById("offline-banner");
  if (!b) return;
  clearTimeout(_bnT);
  if (off) {
    if (!b.classList.contains("show") || b.classList.contains("hide")) {
      b.classList.remove("hide");
      b.classList.add("show");
      b.style.animation = "none";
      void b.offsetWidth;
      b.style.animation = "";
    }
    bnPlace();
  } else if (b.classList.contains("show") && !b.classList.contains("hide")) {
    b.classList.add("hide");
    document.documentElement.style.setProperty("--bn-h", "0px");
    var fin = function () {
      if (!b.classList.contains("hide")) return;
      b.classList.remove("show", "hide");
      try {
        if (b.hidePopover && b.matches(":popover-open")) b.hidePopover();
      } catch (e) {}
    };
    b.addEventListener("animationend", function h(e) {
      if (e.target !== b) return;
      b.removeEventListener("animationend", h);
      fin();
    });
    _bnT = setTimeout(fin, 420);
  }
}
document.addEventListener("fullscreenchange", function () {
  bnPlace();
});
document.addEventListener("webkitfullscreenchange", function () {
  bnPlace();
});
window.addEventListener("resize", function () {
  var b = document.getElementById("offline-banner");
  if (b && b.classList.contains("show")) bnPlace();
});
function hbShow(off) {
  var was = _hbOk;
  _hbOk = !off;
  if (off) hbMsg();
  bnToggle(off);
  try {
    window.dispatchEvent(new Event("leoconn"));
  } catch (e) {}
  document.getElementById("dn").style.opacity = off ? "0.4" : "";
  document.querySelector(".dot").style.background = off ? "var(--dan)" : "";
  if (off) connLostAll();
  else if (!was) {
    cleanFlush();
    upResumeAll();
    try {
      softReload(true);
    } catch (e) {}
  }
}

var _cleanQ = [];
function cleanQueue(o) {
  _cleanQ.push(o);
  cleanFlush();
}
function cleanFlush() {
  var q = _cleanQ.slice();
  _cleanQ = [];
  q.forEach(function (o) {
    var p =
      o.kind === "up"
        ? apiFetch(
            api(
              "/api/upcancel?path=" + encodeURIComponent(o.dir || ""),
              o.drive,
            ),
            {
              method: "POST",
              headers: {
                "X-Filename": encodeURIComponent(o.rel),
                "X-Upload-Id": o.uid || "",
              },
            },
          )
        : apiFetch(api("/api/dlcancel?id=" + encodeURIComponent(o.id)), {
            method: "POST",
          });
    p.then(function () {
      if (o.kind === "up") refreshOnce();
    }).catch(function () {
      _cleanQ.push(o);
    });
  });
}
function connLostAll() {
  _xf.jobs.slice().forEach(function (j) {
    if (j.kind === "up") upPause(j, "connection lost");
    else if (j.pause) j.pause("Connection lost");
  });
}
function leaveCleanup() {
  _xf.jobs.slice().forEach(function (j) {
    try {
      var h = { "X-Leo-Request": "1" };
      if (j.kind === "up") {
        var it = j.list && j.list[j.idx];
        if (it && j.started) {
          h["X-Filename"] = encodeURIComponent(it.rel);
          h["X-Upload-Id"] = it.uid || "";
          fetch(
            api(
              "/api/upcancel?path=" + encodeURIComponent(j.dir || ""),
              j.drive,
            ),
            { method: "POST", keepalive: true, headers: h },
          );
        }
      } else if (j.id2)
        fetch(api("/api/dlcancel?id=" + encodeURIComponent(j.id2)), {
          method: "POST",
          keepalive: true,
          headers: h,
        });
    } catch (e) {}
  });
  try {
    sessionStorage.removeItem("leo.zipjobs");
  } catch (e) {}
}
window.addEventListener("pagehide", function (e) {
  if (!e.persisted) leaveCleanup();
});
window.addEventListener("offline", function () {
  if (_hbOk) hbShow(true);
  else connLostAll();
});
window.addEventListener("online", function () {
  hbCheck();
});
function retryConn() {
  var b = document.querySelector("#offline-banner button"),
    ic = b && b.querySelector("i");
  if (b) {
    if (b.disabled) return;
    b.disabled = true;
    if (ic) ic.classList.add("spin");
  }
  hbCheck(true).then(function (ok) {
    if (b) {
      b.disabled = false;
      if (ic) ic.classList.remove("spin");
    }
    if (!ok) {
      hbMsg();
      var bn = document.getElementById("offline-banner");
      bn.classList.remove("shake");
      void bn.offsetWidth;
      bn.classList.add("shake");
    }
  });
}

function makeMeter() {
  var s = [];
  return function (loaded) {
    var n = Date.now();
    s.push([n, loaded]);
    while (s.length > 2 && n - s[0][0] > 1500) s.shift();
    var dt = (n - s[0][0]) / 1000;
    return dt > 0.2 ? Math.max(0, (loaded - s[0][1]) / dt) : 0;
  };
}
var _bootId = "",
  _netIp = "";
function leoNet(d) {
  if (!d || !d.boot) return;
  if (!_bootId) {
    _bootId = d.boot;
    _netIp = d.ip || "";
    return;
  }
  if (d.boot !== _bootId) {
    _bootId = d.boot;
    _netIp = d.ip || "";
    failAllTransfers("Leo was restarted");
    return;
  }
  if (d.ip && _netIp && d.ip !== _netIp) {
    _netIp = d.ip;
    failAllTransfers("Network address changed");
  }
}
function failAllTransfers(msg) {
  _xf.jobs.slice().forEach(function (j) {
    if (j.kind === "up") upLose(j, msg);
    else if (j.fail) j.fail(true, msg + " \u00b7 zipping stopped", "er");
  });
}
function hbCheck(manual) {
  if (!manual && _hbFly >= 3) return Promise.resolve(_hbOk);
  _hbFly++;
  var t0 = Date.now(),
    ctrl = new AbortController();
  var tid = setTimeout(function () {
    ctrl.abort();
  }, _HB_TIMEOUT);
  return fetch(api("/api/ping"), {
    method: "GET",
    cache: "no-store",
    signal: ctrl.signal,
    priority: "high",
    headers: { "X-Leo-Request": "1" },
  })
    .then(function (r) {
      clearTimeout(tid);
      _hbFly--;
      _hbFail = 0;
      _lastOk = Date.now();
      if (r && r.status === 401) {
        failAllTransfers("Session ended");
        handle401();
        return true;
      }
      if (r && r.ok)
        r.json()
          .then(leoNet)
          .catch(function () {});
      if (!_hbOk) hbShow(false);
      return true;
    })
    .catch(function () {
      clearTimeout(tid);
      _hbFly--;
      _hbFail++;
      var quick = !ctrl.signal.aborted && Date.now() - t0 < 1500;
      var lost =
        manual ||
        navigator.onLine === false ||
        (!upMoving() &&
          ((quick && _hbFail >= 2) ||
            (_hbFail >= 3 && Date.now() - _lastOk > hbSilence())));
      if (_hbOk && lost) hbShow(true);
      return false;
    });
}
document.addEventListener(
  "load",
  function () {
    _lastOk = Date.now();
    _hbFail = 0;
  },
  true,
);
function startHeartbeat() {
  if (_hbInterval) clearInterval(_hbInterval);
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) {
      _hbFail = 0;
      _lastOk = _hbTick = Date.now();
      hbCheck();
    }
  });
  _hbInterval = setInterval(function () {
    if (document.hidden) return;
    var n = Date.now();
    if (n - _hbTick > 4000) {
      _hbFail = 0;
      _lastOk = n;
    }
    _hbTick = n;
    hbCheck();
  }, 1500);
}

function folderParent(path) {
  var i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}
function folderUrl(path) {
  return path ? "/?path=" + encodeURIComponent(path) : "/";
}
function folderState(path) {
  return { path: path, leoNav: true, navIndex: _navIndex };
}
function navCur() {
  return _navWant === null ? cur : _navWant;
}
function isOpening(path, from) {
  return path !== from && (from ? path.indexOf(from + "/") === 0 : path !== "");
}
function pushFolderState(path) {
  _navIndex++;
  history.pushState(folderState(path), "", folderUrl(path));
}
function replaceFolderState(path) {
  history.replaceState(folderState(path), "", folderUrl(path));
}
function histBackFor(key) {
  if (history.state && history.state[key]) {
    _viewerPop = true;
    history.back();
  }
}
window.addEventListener("popstate", function (e) {
  if (_viewerPop) {
    _viewerPop = false;
    return;
  }
  if (document.getElementById("moveov").classList.contains("show")) {
    closeMoveModal(true);
    return;
  }
  if (document.getElementById("rnov").classList.contains("show")) {
    closeRename(true);
    return;
  }
  if (document.getElementById("mkov").classList.contains("show") || _mkHist) {
    closeMk(true);
    return;
  }
  if (
    document.getElementById("propov").classList.contains("show") ||
    _propHist
  ) {
    closeProps(true);
    return;
  }
  if (document.getElementById("viewer").classList.contains("show")) {
    closeViewer(true);
    return;
  }
  var state = e.state || {};
  if (state.move || state.mk || state.rename || state.props || state.viewer) {
    history.back();
    return;
  }
  var index = typeof state.navIndex === "number" ? state.navIndex : null;
  if (index !== null && index > _navIndex && typeof state.path === "string") {
    _navIndex = index;
    replaceFolderState(state.path);
    if (state.path !== navCur()) {
      if (selMode) clearSelection();
      _navWant = state.path;
      loadAnim(state.path, "forward");
    }
    return;
  }
  if (index !== null) _navIndex = index;
  var from = navCur();
  if (!from) {
    history.back();
    return;
  }
  var parent = folderParent(from);
  replaceFolderState(parent);
  if (selMode) clearSelection();
  _navWant = parent;
  loadAnim(parent, "back");
});

function load(p) {
  if (selMode) clearSelection();
  var from = navCur();
  if (p !== from) {
    if (isOpening(p, from)) pushFolderState(p);
    else replaceFolderState(p);
  }
  _navWant = p;
  loadAnim(p, isOpening(p, from) ? "forward" : "back");
}
function reload() {
  loadNoHistory(cur);
}
function softReload(force) {
  loadNoHistory(cur, true, force === true);
}
var _rfT = 0;
var _rfForce = false;
function refreshOnce() {
  _rfForce = true;
  clearTimeout(_rfT);
  _rfT = setTimeout(function () {
    var f = _rfForce;
    _rfForce = false;
    softReload(f);
  }, 80);
}

function cancelFolderLoads() {
  try {
    if (_listCtl) {
      _listCtl.abort();
      _listCtl = null;
    }
  } catch (e) {}
  var g = document.getElementById("grid");
  if (g)
    [].forEach.call(g.querySelectorAll("img"), function (im) {
      if (im.complete && im.naturalWidth > 0) return;
      im.onload = im.onerror = null;
      im.removeAttribute("srcset");
      im.style.visibility = "hidden";
      im.src =
        "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
    });
  _rItems = [];
  _rPos = 0;
}
function resetSearch() {
  var i = document.getElementById("sqi");
  if (!i) return;
  clearTimeout(_filterT);
  if (i.value) {
    i.value = "";
  }
  syncSq();
}
async function loadAnim(p, dir) {
  cancelFolderLoads();
  hCtx();
  hCtxMulti();
  closeDriveMenu();
  var my = ++_navSeq;
  _nav = true;
  var pg = document.getElementById("page");
  pg.style.cssText = "transition:opacity .14s;opacity:0;overflow:hidden";
  await wait(140);
  if (my !== _navSeq) return;
  pg.style.cssText = "transition:none;opacity:0;overflow:hidden";
  resetSearch();
  await loadNoHistory(p);
  if (my !== _navSeq) return;
  pg.style.cssText = "transition:opacity .18s;opacity:1;overflow:hidden";
  setTimeout(function () {
    pg.style.cssText = "";
  }, 200);
  _nav = false;
}

var _fv = {},
  _fvDirs = {},
  _scSig = {};
var _SIDECAR =
  /^(cover|folder|front|album|albumart|artwork|albumartsmall)\.(jpe?g|png|webp)$/i;
function fvSet(dir, items) {
  var sc = "",
    pre = dir ? dir + "/" : "",
    meta = typeof AP_META !== "undefined" ? AP_META : null;
  var current = Object.create(null);
  (items || []).forEach(function (x) {
    if (x.is_dir) return;
    var k = pre + x.name,
      v = x.ver || x.modified + "-" + x.size;
    current[k] = v;
    if (_fv[k] !== undefined && _fv[k] !== v) {
      if (meta) delete meta[k];
      if (typeof lpInvalidatePath === "function") lpInvalidatePath(k);
    }
    _fv[k] = v;
    if (_SIDECAR.test(x.name)) sc += x.name + ":" + v + ";";
  });
  Object.keys(_fvDirs[pre] || {}).forEach(function (k) {
    if (current[k] !== undefined) return;
    delete _fv[k];
    if (meta) delete meta[k];
    if (typeof lpInvalidatePath === "function") lpInvalidatePath(k);
  });
  _fvDirs[pre] = current;
  if (meta && _scSig[pre] !== undefined && _scSig[pre] !== sc) {
    Object.keys(meta).forEach(function (k) {
      if (k.indexOf(pre) === 0 && k.indexOf("/", pre.length) < 0)
        delete meta[k];
    });
  }
  _scSig[pre] = sc;
}
function fvVersion(path) {
  return _fv[path] || "";
}
function fvq(path) {
  var v = fvVersion(path);
  return v ? "&v=" + encodeURIComponent(v) : "";
}
var _loadSeq = 0,
  _listSig = "";
function listSig(p, items) {
  return (
    p +
    "|" +
    (items || [])
      .map(function (x) {
        return (
          x.name +
          ":" +
          x.size +
          ":" +
          x.modified +
          ":" +
          (x.ver || "") +
          ":" +
          (x.is_dir ? 1 : 0)
        );
      })
      .join("|")
  );
}
async function loadNoHistory(p, quiet, force) {
  cur = p;
  if (_navWant === p) _navWant = null;
  bread();
  var seq = ++_loadSeq;
  try {
    if (_listCtl) _listCtl.abort();
  } catch (e) {}
  var ctl = (_listCtl = new AbortController());
  if (!quiet)
    document.getElementById("grid").innerHTML =
      '<div class="empty"><i class="bi bi-hourglass-split"></i><p>Loading...</p></div>';
  try {
    var d = await (
      await apiFetch(
        api(
          "/api/files?path=" +
            encodeURIComponent(p) +
            (quiet && !force ? "" : "&fresh=1"),
        ),
        { cache: "no-store", signal: ctl.signal },
      )
    ).json();
    if (seq !== _loadSeq) return;
    if (!quiet || force) refreshDrives();
    var sig = listSig(p, d.items);
    fvSet(p, d.items);
    if (quiet && !force && sig === _listSig) {
      all = d.items || [];
      return;
    }
    _listSig = sig;
    if (d.error) {
      curLocked = "";
      document.getElementById("grid").innerHTML =
        '<div class="empty"><i class="bi bi-exclamation-triangle"></i><p>Can\u2019t open this folder</p></div>';
      toast(d.error, "er", { wrap: true, ms: 4500 });
      return;
    }
    all = d.items || [];
    render(all);
    lockedNote(d.locked, quiet);
    document.getElementById("st-txt").textContent =
      cnt(
        all.filter(function (x) {
          return x.is_dir;
        }).length,
        "folder",
      ) +
      ", " +
      cnt(
        all.filter(function (x) {
          return !x.is_dir;
        }).length,
        "file",
      );
  } catch (e) {
    if (seq !== _loadSeq || (e && e.name === "AbortError")) return;
    document.getElementById("grid").innerHTML =
      '<div class="empty"><i class="bi bi-wifi-off"></i><p>' +
      esc(e.message) +
      "</p></div>";
    toast(e.message, "er");
  }
}

function setBadge(text) {
  var el = document.getElementById("dn");
  el.innerHTML = '<span class="dn-in"></span>';
  el.firstChild.textContent = text;
  fitBadge();
}
function fitBadge() {
  var el = document.getElementById("dn"),
    inn = el && el.firstChild;
  if (!inn || !inn.classList) return;
  inn.classList.remove("swap");
  inn.style.removeProperty("--shift");
  var over = inn.offsetWidth - el.clientWidth;
  if (over > 2) {
    inn.style.setProperty("--shift", -(over + 2) + "px");
    inn.style.setProperty("--dur", Math.max(4, over / 16 + 3).toFixed(1) + "s");
    inn.classList.add("swap");
  }
}
var _fbT = null;
window.addEventListener("resize", function () {
  clearTimeout(_fbT);
  _fbT = setTimeout(fitBadge, 120);
});
window.addEventListener("orientationchange", function () {
  setTimeout(fitBadge, 250);
});
if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitBadge);

async function init() {
  syncSq();
  try {
    var d = await (await apiFetch(api("/api/info"))).json();
    setBadge(
      d.hostname + (d.network ? " (" + d.network + ")" : "") + " - " + d.ip,
    );
    if (d.drive) {
      driveLabel = d.drive;
      drivePin = d.drive;
    }
    _ffOk = !!d.ffmpeg;
    if (d.disk && d.disk.total > 0) renderDisk(d.disk, d.drive || "D:");
  } catch (e) {
    setBadge("Connected");
  }
  apiFetch(api("/api/drives"))
    .then(function (r) {
      return r.json();
    })
    .then(function (d) {
      _allDrives = d.drives || [];
      bread();
    })
    .catch(function () {});
  var sp = new URLSearchParams(location.search).get("path") || "";
  var hs = history.state;
  _navIndex = hs && typeof hs.navIndex === "number" ? hs.navIndex : 0;
  history.replaceState(folderState(sp), "", folderUrl(sp));
  loadNoHistory(sp);
  startHeartbeat();
  zipRestore();
}

function renderDisk(disk, drive) {
  var total = disk.total,
    used = disk.used,
    free = disk.free;
  var pct = total > 0 ? Math.round((used / total) * 100) : 0;
  function fmt(b) {
    if (!b) return "0 B";
    var k = 1024,
      s = ["B", "KB", "MB", "GB", "TB"],
      i = Math.floor(Math.log(b) / Math.log(k));
    return parseFloat((b / Math.pow(k, i)).toFixed(1)) + " " + s[i];
  }
  var col = pct > 85 ? "var(--dan)" : pct > 60 ? "var(--acc)" : "var(--ok)";
  var el = document.getElementById("disk-bar");
  if (!el) return;
  el.innerHTML =
    '<div class="disk-info">' +
    '<div class="disk-top">' +
    '<span class="disk-drive"><i class="bi bi-hdd-fill"></i> ' +
    esc(drive) +
    "</span>" +
    '<span class="disk-nums">' +
    fmt(used) +
    " / " +
    fmt(total) +
    ' &nbsp;·&nbsp; <span style="color:' +
    col +
    '">' +
    fmt(free) +
    " free</span></span>" +
    "</div>" +
    '<div class="disk-track"><div class="disk-fill" style="width:' +
    pct +
    "%;background:" +
    col +
    '"></div></div>' +
    "</div>";
}

function ext(n) {
  return (n.split(".").pop() || "").toLowerCase();
}
function isImg(n) {
  return [
    "jpg",
    "jpeg",
    "png",
    "gif",
    "webp",
    "bmp",
    "svg",
    "avif",
    "ico",
    "jfif",
  ].includes(ext(n));
}
var _ffOk = false;
function isVid(n) {
  return ["mp4", "mkv", "webm", "mov", "m4v", "3gp", "ogv", "avi"].includes(
    ext(n),
  );
}
function isAud(n) {
  return [
    "mp3",
    "wav",
    "ogg",
    "flac",
    "m4a",
    "aac",
    "opus",
    "wma",
    "wave",
    "bwf",
    "aif",
    "aiff",
    "aifc",
    "alac",
    "ape",
    "wv",
    "oga",
    "m4b",
    "tta",
    "caf",
    "dsf",
    "dff",
    "mp2",
    "ac3",
    "mka",
    "weba",
  ].includes(ext(n));
}
function isPdf(n) {
  return ext(n) === "pdf";
}
var _TXT_EXT = new Set(
  "txt text log md markdown mdx rst adoc org tex bib json jsonc json5 jsonl ndjson geojson js mjs cjs jsx ts tsx py pyw pyi ipynb html htm xhtml css scss sass less xml xsl xslt xsd svg rss atom plist csv tsv psv ini cfg conf config properties env toml yml yaml editorconfig gitignore gitattributes gitmodules dockerignore npmrc babelrc eslintrc prettierrc lock bat cmd ps1 psm1 psd1 sh bash zsh fish ksh vbs vba wsf reg inf c cc cpp cxx h hh hpp hxx ino cs vb fs fsx java kt kts scala groovy gradle go rs swift m mm dart lua pl pm r jl rb erb php phtml asp aspx jsp cfm sql psql tsql pls prisma graphql gql proto thrift cmake make mk mak ninja bzl nix tf tfvars hcl vue svelte astro hbs mustache ejs pug jade twig liquid njk srt vtt ass ssa sub sbv lrc smi txtpl diff patch csr crt pem pub asc sig key ldif ics vcf vcard url webloc desktop service rules gitkeep nfo diz readme license changelog authors todo".split(
    " ",
  ),
);
var _TXT_NAMES = new Set([
  "readme",
  "license",
  "licence",
  "copying",
  "notice",
  "authors",
  "changelog",
  "changes",
  "contributing",
  "todo",
  "makefile",
  "dockerfile",
  "vagrantfile",
  "gemfile",
  "rakefile",
  "procfile",
  "jenkinsfile",
  "cname",
  "hosts",
  "requirements",
]);
function isTxt(n) {
  var b = String(n).toLowerCase(),
    e = ext(n);
  if (b.indexOf(".") < 0 || b.lastIndexOf(".") === 0)
    return (
      _TXT_NAMES.has(b.replace(/^\./, "")) || _TXT_EXT.has(b.replace(/^\./, ""))
    );
  return _TXT_EXT.has(e);
}
function isView(n) {
  return isImg(n) || isVid(n) || isAud(n) || isPdf(n) || isTxt(n);
}

function fileIcon(n, isDir, sz) {
  var s = sz || "font-size:clamp(25px,5.5vw,34px)";
  if (isDir)
    return '<i class="bi bi-folder-fill" style="color:#f5a623;' + s + '"></i>';
  if (isImg(n))
    return '<i class="bi bi-image-fill" style="color:#7dd3fc;' + s + '"></i>';
  if (isVid(n))
    return (
      '<i class="bi bi-play-circle-fill" style="color:#a78bfa;' + s + '"></i>'
    );
  if (isAud(n))
    return (
      '<i class="bi bi-music-note-beamed" style="color:#f472b6;' + s + '"></i>'
    );
  if (isPdf(n))
    return (
      '<i class="bi bi-file-earmark-pdf-fill" style="color:#f87171;' +
      s +
      '"></i>'
    );
  if (isTxt(n))
    return (
      '<i class="bi bi-file-earmark-text-fill" style="color:#94a3b8;' +
      s +
      '"></i>'
    );
  var e = ext(n),
    m = {
      doc: "bi-file-earmark-word-fill:#60a5fa",
      docx: "bi-file-earmark-word-fill:#60a5fa",
      xls: "bi-file-earmark-excel-fill:#4ade80",
      xlsx: "bi-file-earmark-excel-fill:#4ade80",
      ppt: "bi-file-earmark-ppt-fill:#fb923c",
      pptx: "bi-file-earmark-ppt-fill:#fb923c",
      zip: "bi-file-zip-fill:#fbbf24",
      rar: "bi-file-zip-fill:#fbbf24",
      "7z": "bi-file-zip-fill:#fbbf24",
      exe: "bi-gear-fill:#94a3b8",
      apk: "bi-android2:#4ade80",
    };
  if (m[e]) {
    var pp = m[e].split(":");
    return (
      '<i class="bi ' + pp[0] + '" style="color:' + pp[1] + ";" + s + '"></i>'
    );
  }
  return (
    '<i class="bi bi-file-earmark-fill" style="color:#475569;' + s + '"></i>'
  );
}

function fs(b) {
  if (!b) return "0 B";
  var k = 1024,
    s = ["B", "KB", "MB", "GB", "TB"],
    i = Math.floor(Math.log(b) / Math.log(k));
  return parseFloat((b / Math.pow(k, i)).toFixed(1)) + " " + s[i];
}
function fspeed(bps) {
  if (bps < 1024) return bps.toFixed(0) + " B/s";
  if (bps < 1048576) return (bps / 1024).toFixed(1) + " KB/s";
  return (bps / 1048576).toFixed(2) + " MB/s";
}
function ftime(sec) {
  if (!isFinite(sec) || sec < 2) return "";
  if (sec < 60) return " · ETA " + Math.ceil(sec) + "s";
  if (sec < 3600)
    return " · ETA " + Math.floor(sec / 60) + "m " + Math.ceil(sec % 60) + "s";
  return (
    " · ETA " +
    Math.floor(sec / 3600) +
    "h " +
    Math.floor((sec % 3600) / 60) +
    "m"
  );
}

var TH = {
  io: null,
  queue: [],
  run: [],
  busy: { i: 0, v: 0, a: 0 },
  lim: { i: 4, v: 2, a: 6 },
  total: 5,
  gen: 0,
  hold: 0,
};
function thBusy() {
  return TH.busy.i + TH.busy.v + TH.busy.a;
}
function thScore(el) {
  var r = el.getBoundingClientRect(),
    h = window.innerHeight || 800;
  var d = r.bottom < 0 ? -r.bottom : r.top > h ? r.top - h : 0;
  return d > 0 ? 1e5 + d : Math.max(0, r.top) * 10 + r.left / 100;
}
function thReset() {
  TH.gen++;
  TH.run.forEach(function (t) {
    var im = t.img;
    if (im && t.state === 2) {
      try {
        im.removeAttribute("src");
      } catch (e) {}
    }
    t.state = 0;
  });
  TH.queue = [];
  TH.run = [];
  TH.busy = { i: 0, v: 0, a: 0 };
  if (TH.io) {
    TH.io.disconnect();
    TH.io = null;
  }
}
function thFree(t) {
  if (t.gen !== TH.gen || t.state !== 2) return false;
  var i = TH.run.indexOf(t);
  if (i >= 0) TH.run.splice(i, 1);
  TH.busy[t.kind] = Math.max(0, TH.busy[t.kind] - 1);
  return true;
}
function thDone(t) {
  if (thFree(t)) {
    t.state = 3;
    thPump();
  }
}
function thCancel(t) {
  if (!thFree(t)) return;
  if (t.kind === "a") {
    t.attempt++;
    clearTimeout(t.retry);
  }
  if (t.img) {
    t.img.removeAttribute("src");
    if (t.kind === "a") {
      t.img.remove();
      t.img = null;
    }
  }
  t.state = 0;
  thPump();
}
function thHold(on) {
  if (on) {
    if (TH.hold) return;
    TH.hold = 1;
    TH.run.slice().forEach(thCancel);
    return;
  }
  if (!TH.hold) return;
  TH.hold = 0;
  [].forEach.call(document.querySelectorAll(".thumb[data-w]"), function (el) {
    var t = el._th;
    if (!t || t.gen !== TH.gen || t.state !== 0) return;
    if (TH.io) {
      TH.io.unobserve(el);
      TH.io.observe(el);
    } else {
      t.state = 1;
      TH.queue.push(t);
    }
  });
  thPump();
}
function thPump() {
  for (;;) {
    if (TH.hold || thBusy() >= TH.total) return;
    var best = -1,
      bs = 1e12,
      i,
      t,
      s;
    for (i = 0; i < TH.queue.length; i++) {
      t = TH.queue[i];
      if (!t.el.isConnected || t.gen !== TH.gen) {
        TH.queue.splice(i--, 1);
        t.state = 0;
        continue;
      }
      if (TH.busy[t.kind] >= TH.lim[t.kind]) continue;
      s = thScore(t.el);
      if (s < bs) {
        bs = s;
        best = i;
      }
    }
    if (best < 0) return;
    const task = TH.queue.splice(best, 1)[0];
    task.state = 2;
    TH.busy[task.kind]++;
    TH.run.push(task);
    if (task.kind === "a")
      task.start(function () {
        thDone(task);
      });
    else task.img.setAttribute("src", task.img.getAttribute("data-src"));
  }
}
function thSeen(el, near) {
  var t = el._th;
  if (!t || t.state === 3 || t.gen !== TH.gen) return;
  if (near) {
    if (t.state === 0) {
      t.state = 1;
      TH.queue.push(t);
    }
  } else if (t.state === 1) {
    var i = TH.queue.indexOf(t);
    if (i >= 0) TH.queue.splice(i, 1);
    t.state = 0;
  } else if (t.state === 2) thCancel(t);
}
function thWatch(grid) {
  var tiles = grid.querySelectorAll(".thumb:not([data-w])");
  if (!tiles.length) return;
  if (!TH.io && window.IntersectionObserver) {
    TH.io = new IntersectionObserver(
      function (es) {
        es.forEach(function (en) {
          thSeen(en.target, en.isIntersecting);
        });
        thPump();
      },
      { rootMargin: "500px 0px" },
    );
  }
  [].forEach.call(tiles, function (tile) {
    var im = tile.querySelector("img[data-src]"),
      t = null;
    if (im)
      t = {
        el: tile,
        img: im,
        kind: im.getAttribute("data-k") === "v" ? "v" : "i",
        state: 0,
        gen: TH.gen,
      };
    else if (tile.classList.contains("aud")) {
      t = {
        el: tile,
        kind: "a",
        state: 0,
        gen: TH.gen,
        attempt: 0,
        start: function (done) {
          audTile(this, done);
        },
      };
    }
    tile.setAttribute("data-w", "1");
    if (!t) return;
    tile._th = t;
    if (im) im._th = t;
    if (TH.io) TH.io.observe(tile);
    else {
      t.state = 1;
      TH.queue.push(t);
    }
  });
  thPump();
}
function thOk(im) {
  var t = im.closest(".thumb");
  if (t) t.classList.remove("loading");
  if (im._th) thDone(im._th);
}
function thErr(im) {
  if (!im.getAttribute("src")) return;
  var tile = im.closest(".thumb");
  if (tile) {
    tile.classList.remove("loading");
    if (im.getAttribute("data-k") === "v") im.remove();
    else {
      var item = tile.closest(".item"),
        p = item ? item.getAttribute("data-path") || "" : "",
        host = tile.querySelector(".thumb-in");
      if (host) host.innerHTML = fileIcon(p.split("/").pop(), false);
    }
  }
  if (im._th) thDone(im._th);
}

var _R_BATCH = 60,
  _rItems = [],
  _rPos = 0,
  _rIO = null;
function thumbable(n) {
  return /\.(jpe?g|jfif|png|webp|bmp|gif)$/i.test(n);
}

function itemHtml(it, i, first) {
  var nm = it.name,
    isDir = it.is_dir;
  var nq = esc(nm.replace(/\\/g, "\\\\").replace(/'/g, "\\'"));
  var fp = cur ? cur + "/" + nm : nm;
  var fpq = esc(fp.replace(/\\/g, "\\\\").replace(/'/g, "\\'"));
  var delay = first ? (Math.min(i, 12) * 0.025).toFixed(3) : "0";
  var isSel = selected.has(fp);
  var tHtml;
  if (isDir) {
    tHtml =
      '<div class="thumb"><div class="thumb-in">' +
      fileIcon(nm, true) +
      "</div></div>";
  } else if (isImg(nm) && thumbable(nm)) {
    var tu = api("/api/thumb?path=" + encodeURIComponent(fp) + fvq(fp));
    tHtml =
      '<div class="thumb loading" id="th-' +
      i +
      '">' +
      '<div class="thumb-in"><img data-src="' +
      tu +
      '" data-k="i" decoding="async" onload="thOk(this)" onerror="thErr(this)">' +
      "</div></div>";
  } else if (isVid(nm)) {
    if (!_ffOk) {
      tHtml =
        '<div class="thumb" id="th-' +
        i +
        '">' +
        '<div class="thumb-in vph" id="thi-' +
        i +
        '"></div>' +
        '<div class="play-badge"><div class="pbi"><i class="bi bi-play-fill"></i></div></div>' +
        "</div>";
    } else {
      var vtu = api("/api/thumb?path=" + encodeURIComponent(fp) + fvq(fp));
      tHtml =
        '<div class="thumb loading" id="th-' +
        i +
        '">' +
        '<div class="thumb-in vph" id="thi-' +
        i +
        '"><img data-src="' +
        vtu +
        '" data-k="v" decoding="async" style="width:100%;height:100%;object-fit:cover;display:block" onload="thOk(this)" onerror="thErr(this)"></div>' +
        '<div class="play-badge"><div class="pbi"><i class="bi bi-play-fill"></i></div></div>' +
        "</div>";
    }
  } else if (isAud(nm)) {
    tHtml =
      '<div class="thumb aud"><div class="thumb-in">' +
      fileIcon(nm, false) +
      "</div></div>";
  } else {
    tHtml =
      '<div class="thumb"><div class="thumb-in">' +
      fileIcon(nm, false) +
      "</div></div>";
  }
  return (
    '<div class="item' +
    (isSel ? " selected" : "") +
    (selMode ? " selmode" : "") +
    (it.prot ? " prot" : "") +
    '" ' +
    'style="animation-delay:' +
    delay +
    's" ' +
    'data-path="' +
    esc(fp) +
    '" ' +
    "onclick=\"handleTap('" +
    nq +
    "'," +
    isDir +
    ",'" +
    fpq +
    "')\" " +
    "oncontextmenu=\"showCtx(event,'" +
    nq +
    "'," +
    isDir +
    ",'" +
    fpq +
    "')\">" +
    '<div class="sel-chk"><i class="bi bi-check2"></i></div>' +
    tHtml +
    '<div class="cinfo">' +
    '<div class="nm" title="' +
    esc(nm) +
    '">' +
    esc(nm) +
    "</div>" +
    '<div class="sz">' +
    (isDir
      ? '<i class="bi bi-folder2-open" style="font-size:9px"></i> Folder'
      : fs(it.size)) +
    '<span class="dt">' +
    fdate(it.modified) +
    "</span></div>" +
    "</div></div>"
  );
}

function renderMore(first) {
  if (_rPos >= _rItems.length) return;
  var grid = document.getElementById("grid");
  var start = _rPos,
    end = Math.min(start + _R_BATCH, _rItems.length),
    h = "";
  for (var i = start; i < end; i++) h += itemHtml(_rItems[i], i, first);
  grid.insertAdjacentHTML("beforeend", h);
  _rPos = end;
  audWatch(grid);
}

function audWatch(grid) {
  thWatch(grid);
}
function audTile(task, done) {
  var thumb = task.el,
    attempt = ++task.attempt;
  var item = thumb.closest(".item"),
    host = thumb.querySelector(".thumb-in");
  if (!item || !host) {
    done();
    return;
  }
  var path = item.getAttribute("data-path");
  function current() {
    return task.gen === TH.gen && task.attempt === attempt && task.state === 2;
  }
  function cover(tries) {
    if (!current()) return;
    if (!thumb.isConnected) {
      done();
      return;
    }
    var im = (task.img = new Image());
    im.className = "cov";
    im.decoding = "async";
    im.onload = function () {
      if (current()) {
        im.classList.add("ok");
        done();
      }
    };
    im.onerror = function () {
      if (!current()) return;
      im.remove();
      task.img = null;
      if (tries < 3)
        task.retry = setTimeout(
          function () {
            cover(tries + 1);
          },
          1200 * (tries + 1),
        );
      else done();
    };
    host.appendChild(im);
    im.src = api(
      "/api/cover?w=240&path=" +
        encodeURIComponent(path) +
        fvq(path) +
        (tries ? "&r=" + tries : ""),
    );
  }
  apFetchMeta(path).then(function (m) {
    if (!current()) return;
    if (!thumb.isConnected || !m) {
      done();
      return;
    }
    if (m.unsupported) {
      item.classList.add("unsup");
      done();
    } else if (m.cover || m.probeCover) cover(0);
    else done();
  });
}

function audPopup(m) {
  var msg;
  if (m.by === "browser")
    msg =
      (m.label ? m.label + " audio" : "This audio") +
      " isn't supported by this browser.";
  else if (m.fmt && !/^(Unreadable|No audio)$/.test(m.fmt))
    msg = m.fmt + " audio isn't supported by Leo or this browser.";
  else if (m.label)
    msg = m.label + " audio isn't supported by Leo or this browser.";
  else msg = m.why || "This audio isn't supported by Leo or this browser.";
  toast(msg, "er", { icon: "bi-music-note-beamed", wrap: true });
}
function openAudio(nm, path) {
  if (AP_BAD[path]) {
    audPopup(AP_BAD[path]);
    return;
  }
  var m = AP_META[path];
  if (m) {
    if (m.unsupported) audPopup(m);
    else openViewer(nm);
    return;
  }
  apFetchMeta(path, true).then(function (mm) {
    if (mm && mm.unsupported) audPopup(mm);
    else openViewer(nm);
  });
}
function fillMore() {
  var more = document.getElementById("grid-more"),
    guard = 0;
  if (!more) return;
  while (
    _rPos < _rItems.length &&
    guard++ < 6 &&
    more.getBoundingClientRect().top < window.innerHeight + 1400
  )
    renderMore(false);
}
function render(items) {
  var f = sortedView(items),
    grid = document.getElementById("grid");
  grid.className = "grid" + (viewMode === "list" ? " list" : "");
  if (!f.length) {
    thReset();
    _rItems = [];
    _rPos = 0;
    grid.innerHTML =
      '<div class="empty"><i class="bi bi-inbox"></i><p>Nothing here</p></div>';
    return;
  }
  _rItems = f;
  _rPos = 0;
  grid.innerHTML = "";
  thReset();
  var more = document.getElementById("grid-more");
  if (!more) {
    more = document.createElement("div");
    more.id = "grid-more";
    more.style.cssText = "height:1px;width:100%";
    grid.parentNode.appendChild(more);
  }
  if (!_rIO && window.IntersectionObserver) {
    _rIO = new IntersectionObserver(
      function (es) {
        if (
          es.some(function (e) {
            return e.isIntersecting;
          })
        )
          fillMore();
      },
      { rootMargin: "1400px 0px" },
    );
    _rIO.observe(more);
  }
  renderMore(true);
  requestAnimationFrame(fillMore);
}

function handleTap(nm, isDir, fp) {
  if (selMode) {
    toggleSelect(fp);
    return;
  }
  if (selected.size > 0) {
    toggleSelect(fp);
    return;
  }
  if (isDir) {
    load(cur ? cur + "/" + nm : nm);
  } else if (isAud(nm)) {
    openAudio(nm, fp);
  } else if (isView(nm)) {
    openViewer(nm);
  } else {
    toast("Long-press for options", "ok");
  }
}
function toggleSelMode() {
  if (selMode) {
    clearSelection();
  } else {
    selMode = true;
    updateSelBtn();
    updateSelbar();
    render(all);
  }
}
function clearSelection() {
  selMode = false;
  selected.clear();
  updateSelBtn();
  updateSelbar();
  render(all);
}
function updateSelBtn() {
  var b = document.getElementById("sel-btn");
  if (selMode) b.classList.add("active-sel");
  else b.classList.remove("active-sel");
}
function shownPaths() {
  return sortedView(all).map(function (item) {
    return cur ? cur + "/" + item.name : item.name;
  });
}
function onlyShownSelected(paths) {
  return (
    paths.length > 0 &&
    selected.size === paths.length &&
    paths.every(function (fp) {
      return selected.has(fp);
    })
  );
}
function selectAll() {
  var paths = shownPaths();
  var same = onlyShownSelected(paths);
  selected.clear();
  if (!same)
    paths.forEach(function (fp) {
      selected.add(fp);
    });
  updateSelbar();
  render(all);
}
function toggleSelect(fp) {
  if (selected.has(fp)) selected.delete(fp);
  else selected.add(fp);
  updateSelbar();
  var card = document.querySelector('[data-path="' + CSS.escape(fp) + '"]');
  if (card) card.classList.toggle("selected", selected.has(fp));
}
function updateSelbar() {
  var n = selected.size;
  document.getElementById("sel-count").textContent = n;
  document.getElementById("selbar").classList.toggle("show", selMode || n > 0);
  var allOn = n > 0 && onlyShownSelected(shownPaths());
  var sa = document.getElementById("sel-all-btn");
  if (sa) sa.classList.toggle("on", allOn);
}

function bread() {
  var el = document.getElementById("bread"),
    parts = cur ? cur.split("/") : [];
  var multi = _allDrives.length > 1;
  var chipHtml = multi
    ? '<span class="drive-chip drive-chip-btn" onclick="toggleDriveMenu(event)" title="Switch drive">' +
      '<i class="bi bi-hdd-fill" style="font-size:9px"></i> ' +
      esc(driveLabel) +
      '<i class="bi bi-chevron-down drive-chip-arr"></i>' +
      "</span>"
    : '<span class="drive-chip"><i class="bi bi-hdd-fill" style="font-size:9px"></i> ' +
      esc(driveLabel) +
      "</span>";

  var h =
    '<span class="crumb' +
    (cur === "" ? " active" : "") +
    '" data-k="root|' +
    esc(driveLabel) +
    "|" +
    (multi ? 1 : 0) +
    '" onclick="load(\'\')" oncontextmenu="showCrumbCtx(event,\'\')">' +
    '<i class="bi bi-house-door-fill"></i> Root' +
    chipHtml +
    "</span>";
  var acc = "";
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    acc = acc ? acc + "/" + p : p;
    var pa = esc(acc.replace(/'/g, "\\'"));
    h +=
      '<span class="bread-sep" data-k="sep' +
      i +
      '"><i class="bi bi-chevron-right"></i></span>';
    h +=
      '<span class="crumb' +
      (i === parts.length - 1 ? " active" : "") +
      '" data-k="p|' +
      esc(acc) +
      '" onclick="load(\'' +
      pa +
      "')\" oncontextmenu=\"showCrumbCtx(event,'" +
      pa +
      "')\">" +
      esc(p) +
      "</span>";
  }
  var ind = el.querySelector(".bread-ind"),
    first = !ind;
  if (!ind) {
    ind = document.createElement("span");
    ind.className = "bread-ind snap";
    el.appendChild(ind);
  }
  var tpl = document.createElement("div");
  tpl.innerHTML = h;
  var nn = tpl.children,
    i2;
  var list = Array.prototype.filter.call(el.children, function (c) {
    return c !== ind;
  });
  for (i2 = 0; i2 < nn.length; i2++) {
    var ex = list[i2],
      nw = nn[i2];
    if (ex && ex.getAttribute("data-k") === nw.getAttribute("data-k")) {
      ex.classList.toggle("active", nw.classList.contains("active"));
    } else if (ex) {
      el.replaceChild(nw.cloneNode(true), ex);
    } else {
      el.insertBefore(nw.cloneNode(true), ind);
    }
  }
  for (i2 = list.length - 1; i2 >= nn.length; i2--) el.removeChild(list[i2]);
  placeBreadInd(first);
  setTimeout(function () {
    var max = el.scrollWidth - el.clientWidth;
    if (el.scrollTo) el.scrollTo({ left: max, behavior: "smooth" });
    else el.scrollLeft = el.scrollWidth;
  }, 50);
}
function placeBreadInd(snap) {
  var el = document.getElementById("bread"),
    ind = el && el.querySelector(".bread-ind");
  if (!ind) return;
  var a = el.querySelector(".crumb.active");
  if (!a) {
    ind.classList.remove("on");
    return;
  }
  if (snap) ind.classList.add("snap");
  ind.style.left = a.offsetLeft + "px";
  ind.style.top = a.offsetTop + "px";
  ind.style.width = a.offsetWidth + "px";
  ind.style.height = a.offsetHeight + "px";
  ind.classList.add("on");
  if (snap) {
    void ind.offsetWidth;
    ind.classList.remove("snap");
  }
}
window.addEventListener("resize", function () {
  placeBreadInd(true);
});
if (document.fonts && document.fonts.ready)
  document.fonts.ready.then(function () {
    placeBreadInd(true);
  });
function goUp() {
  var c = navCur();
  if (!c) return;
  load(folderParent(c));
}
var _filterT = 0;
function syncSq() {
  var i = document.getElementById("sqi"),
    b = i && i.parentNode;
  if (b) b.classList.toggle("has-q", !!i.value);
}
function filter() {
  syncSq();
  clearTimeout(_filterT);
  _filterT = setTimeout(function () {
    render(all);
    updateSelbar();
  }, 140);
}
function clearSearch() {
  var i = document.getElementById("sqi");
  if (!i) return;
  i.value = "";
  syncSq();
  clearTimeout(_filterT);
  render(all);
  updateSelbar();
  if (
    window.matchMedia &&
    matchMedia("(hover: hover) and (pointer: fine)").matches
  )
    i.focus();
}
window.addEventListener("pageshow", syncSq);

function closeDriveMenu(m) {
  m = m || document.getElementById("drive-menu");
  if (!m || m._closing) return;
  m._closing = true;
  m.classList.add("closing");
  setTimeout(function () {
    m.remove();
  }, 160);
}
function applyDrives(list) {
  _allDrives = list || [];
  var a = _allDrives.filter(function (x) {
    return x.active;
  })[0];
  if (a && a.total > 0)
    renderDisk({ total: a.total, used: a.used, free: a.free }, a.letter);
  bread();
  var m = document.getElementById("drive-menu");
  if (m && !m._closing && m._fill) m._fill();
}
function refreshDrives() {
  return apiFetch(api("/api/drives"))
    .then(function (r) {
      return r.json();
    })
    .then(function (d) {
      applyDrives(d && d.drives);
    })
    .catch(function () {});
}
function refreshDisk() {
  return refreshDrives();
}
function toggleDriveMenu(e) {
  e.stopPropagation();
  var existing = document.getElementById("drive-menu");
  if (existing && !existing._closing) {
    closeDriveMenu(existing);
    return;
  }
  if (existing) existing.remove();

  var menu = document.createElement("div");
  menu.id = "drive-menu";
  menu.className = "drive-menu";

  function fmtSize(b) {
    if (!b) return "?";
    var k = 1024,
      s = ["B", "KB", "MB", "GB", "TB"],
      i = Math.floor(Math.log(b) / Math.log(k));
    return parseFloat((b / Math.pow(k, i)).toFixed(1)) + " " + s[i];
  }

  function fill() {
    menu.innerHTML = "";
    _allDrives.forEach(function (drv) {
      var pct = drv.total > 0 ? Math.round((drv.used / drv.total) * 100) : 0;
      var col = pct > 85 ? "var(--dan)" : pct > 60 ? "var(--acc)" : "var(--ok)";
      var item = document.createElement("div");
      item.className = "drive-item" + (drv.active ? " drive-item-active" : "");
      item.innerHTML =
        '<div class="drive-item-top">' +
        '<i class="bi bi-hdd-fill" style="color:' +
        (drv.active ? "var(--acc)" : "var(--mut)") +
        ';font-size:14px"></i>' +
        '<span class="drive-item-letter">' +
        esc(drv.letter) +
        "</span>" +
        (drv.active ? '<span class="drive-item-badge">Root</span>' : "") +
        '<span class="drive-item-free" style="color:' +
        col +
        '">' +
        fmtSize(drv.free) +
        " free</span>" +
        "</div>" +
        (drv.total > 0
          ? '<div class="drive-item-track"><div class="drive-item-fill" style="width:' +
            pct +
            "%;background:" +
            col +
            '"></div></div>'
          : "");
      item.onclick = function () {
        if (drv.active) {
          closeDriveMenu(menu);
          reload();
          refreshDisk();
        } else switchDrive(drv.letter);
      };
      menu.appendChild(item);
    });
  }
  fill();

  var chip = e.currentTarget;
  var rect = chip.getBoundingClientRect();
  menu.style.top = rect.bottom + 6 + "px";
  menu.style.left = rect.left + "px";
  document.body.appendChild(menu);

  menu._fill = fill;
  refreshDrives();

  setTimeout(function () {
    document.addEventListener("click", function _close(ev) {
      if (!menu.contains(ev.target)) {
        closeDriveMenu(menu);
        document.removeEventListener("click", _close);
      }
    });
  }, 0);
}

async function switchDrive(letter) {
  closeDriveMenu();
  try {
    var d = await (
      await apiFetch(api("/api/setdrive"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ drive: letter }),
      })
    ).json();
    if (!d.success) {
      toast(d.error || "Failed to switch drive", "er");
      return;
    }
    driveLabel = d.drive;
    drivePin = d.drive;
    _fv = {};
    _fvDirs = {};
    _scSig = {};
    if (typeof AP_META !== "undefined") AP_META = {};
    if (typeof LP_MEM !== "undefined") LP_MEM = {};
    _allDrives.forEach(function (drv) {
      drv.active = drv.letter === d.drive;
    });
    if (d.disk && d.disk.total > 0) renderDisk(d.disk, d.drive);
    cur = "";
    _navWant = null;
    replaceFolderState("");
    loadAnim("", "forward");
    toast("Switched to " + d.drive, "ok");
  } catch (e) {
    toast("Drive switch failed: " + e.message, "er");
  }
}

var CTX_PARTS = [
  "ctx-view",
  "ctx-dl",
  "ctx-sep1",
  "ctx-rename",
  "ctx-mv",
  "ctx-pr",
  "ctx-sel",
  "ctx-sep2",
  "ctx-del",
];
function ctxShape(kind, nm, isDir) {
  var show = {};
  if (kind === "root") show = { "ctx-dl": 1, "ctx-sep1": 1, "ctx-pr": 1 };
  else if (kind === "crumb")
    show = {
      "ctx-dl": 1,
      "ctx-sep1": 1,
      "ctx-rename": 1,
      "ctx-mv": 1,
      "ctx-pr": 1,
      "ctx-sep2": 1,
      "ctx-del": 1,
    };
  else {
    CTX_PARTS.forEach(function (id) {
      show[id] = 1;
    });
    if (isDir || !isView(nm)) delete show["ctx-view"];
  }
  CTX_PARTS.forEach(function (id) {
    document.getElementById(id).style.display = show[id] ? "" : "none";
  });
}
function showCrumbCtx(e, fp) {
  e.preventDefault();
  e.stopPropagation();
  hCtx();
  hCtxMulti();
  var top = fp === "";
  ct = {
    nm: top ? driveLabel.replace(/:$/, "") : fp.split("/").pop(),
    isDir: true,
    fp: fp,
    crumb: true,
  };
  ctxShape(top ? "root" : "crumb");
  var m = document.getElementById("ctx");
  m.style.left = Math.max(8, Math.min(e.clientX, innerWidth - 175)) + "px";
  m.style.top =
    Math.max(8, Math.min(e.clientY, innerHeight - (top ? 120 : 265))) + "px";
  m.classList.add("show");
}
function showCtx(e, nm, isDir, fp) {
  e.preventDefault();
  e.stopPropagation();
  hCtx();
  hCtxMulti();
  ct = { nm: nm, isDir: isDir, fp: fp };
  if (selected.size > 0) {
    document.getElementById("ctx-multi-count").textContent = selected.size;
    document.getElementById("ctx-multi-lbl").textContent =
      selected.size === 1 ? "item" : "items";
    var m = document.getElementById("ctx-multi");
    m.style.left = Math.min(e.clientX, innerWidth - 185) + "px";
    m.style.top = Math.min(e.clientY, innerHeight - 225) + "px";
    m.classList.add("show");
  } else {
    ctxShape("item", nm, isDir);
    var m = document.getElementById("ctx");
    m.style.left = Math.min(e.clientX, innerWidth - 175) + "px";
    m.style.top = Math.min(e.clientY, innerHeight - 265) + "px";
    m.classList.add("show");
  }
}
document.addEventListener("click", function (e) {
  if (!e.target.closest(".ctx") && !e.target.closest("#ctx-multi")) {
    hCtx();
    hCtxMulti();
  }
});
function hCtx() {
  var m = document.getElementById("ctx");
  m.classList.remove("show");
  m.classList.add("hide");
  setTimeout(function () {
    m.classList.remove("hide");
  }, 180);
}
function hCtxMulti() {
  var m = document.getElementById("ctx-multi");
  m.classList.remove("show");
  m.classList.add("hide");
  setTimeout(function () {
    m.classList.remove("hide");
  }, 180);
}

function cView() {
  if (ct && !ct.isDir && isView(ct.nm)) {
    if (isAud(ct.nm)) openAudio(ct.nm, cur ? cur + "/" + ct.nm : ct.nm);
    else openViewer(ct.nm);
  }
  hCtx();
}
async function cRename() {
  hCtx();
  if (!ct) return;
  var nm = ct.nm,
    fp = ct.fp,
    crumb = !!ct.crumb;
  var g = await guardCheck([fp], "rename", crumb);
  if (g.bad.length) {
    guardToast(g, "rename");
    return;
  }
  showRename(nm, crumb ? fp : undefined);
}
function cProps() {
  if (ct) showProps([ct.fp]);
  hCtx();
}
function cMove() {
  showMoveModal(ct ? ct.fp : null, !!(ct && ct.crumb));
  hCtx();
}
function cDl() {
  if (!ct) return;
  hCtx();
  if (ct.isDir) {
    _singleZipDownload([ct.fp], ct.nm);
  } else {
    downloadFile(ct.fp, ct.nm, sizeOfPath(ct.fp));
  }
}
async function cDel() {
  hCtx();
  if (!ct) return;
  var fp = ct.fp,
    nm = ct.nm,
    crumb = !!ct.crumb;
  var g = await guardCheck([fp], undefined, crumb);
  if (g.bad.length) {
    guardToast(g, "delete");
    return;
  }
  if (!confirm('Delete "' + nm + '"?')) return;
  if (crumb) {
    load(folderParent(fp));
    await waitFolder(folderParent(fp), nm);
  }
  softDelete([fp], 'Deleted "' + nm + '"');
}
function waitFolder(par, nm) {
  return new Promise(function (res) {
    var t0 = Date.now();
    (function poll() {
      var ready =
        cur === par &&
        all.some(function (x) {
          return x.name === nm;
        });
      if (ready) {
        setTimeout(res, 380);
        return;
      }
      if (Date.now() - t0 > 4000) {
        res();
        return;
      }
      setTimeout(poll, 60);
    })();
  });
}

var TOAST_MS = 2000,
  UNDO_TOAST_MS = 4000;
var UNDO_MS = UNDO_TOAST_MS,
  _pendDel = new Set(),
  _pendJobs = [];
var POPUP_LAG = 130;

var LEO_FILE_MS = 360;
var LEO_POP = "cubic-bezier(.18,.7,.32,1)",
  LEO_SETTLE = "cubic-bezier(.36,0,.64,1)";
var LEO_SHRINK = "cubic-bezier(.36,0,.64,1)",
  LEO_GROW = "cubic-bezier(.36,0,.64,1)";
var LEO_PEAK = 0.22,
  LEO_GONE = 0.72,
  LEO_FADE_END = 0.88,
  LEO_MIN_SCALE = 0.02,
  LEO_POP_SCALE = 1.1;
function leoReduced() {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch (e) {
    return false;
  }
}

function leoFileRects(host, bulk) {
  var rows = host._leoFiltered
    ? host.querySelectorAll(".ap-row:not(.hide)")
    : host.children;
  var rects = new Map(),
    height = window.innerHeight,
    lo = 0,
    hi = rows.length;
  if (!bulk) {
    while (lo < hi) {
      var mid = (lo + hi) >>> 1;
      if (rows[mid].getBoundingClientRect().bottom < -height) lo = mid + 1;
      else hi = mid;
    }
  }
  for (var i = lo; i < rows.length; i++) {
    var rect = rows[i].getBoundingClientRect();
    if (!bulk && rect.top > 2 * height) break;
    if (rect.width && rect.height) rects.set(rows[i], rect);
  }
  return rects;
}

function leoInView(r) {
  return r && r.bottom >= -16 && r.top <= window.innerHeight + 16;
}
function leoPose(x, y, sx, sy) {
  return (
    "translate3d(" +
    x +
    "px," +
    y +
    "px,0) scale(" +
    sx +
    "," +
    (sy === undefined ? sx : sy) +
    ")"
  );
}

function leoNudge(r, targets) {
  var left = 0,
    right = 0,
    up = 0,
    down = 0;
  targets.forEach(function (t) {
    if (
      Math.max(
        t.left - r.right,
        r.left - t.right,
        t.top - r.bottom,
        r.top - t.bottom,
      ) > 18
    )
      return;
    if (r.left >= t.right - 1) right = Math.max(right, t.width * 0.05);
    if (r.right <= t.left + 1) left = Math.max(left, t.width * 0.05);
    if (r.top >= t.bottom - 1) down = Math.max(down, t.height * 0.05);
    if (r.bottom <= t.top + 1) up = Math.max(up, t.height * 0.05);
  });
  return {
    x: (right - left) / (left && right ? 2 : 1),
    y: (down - up) / (up && down ? 2 : 1),
    sx: left && right ? Math.max(0.8, 1 - (left + right) / r.width) : 1,
    sy: up && down ? Math.max(0.8, 1 - (up + down) / r.height) : 1,
  };
}

var leoRunningFileMotion = new Set();
if (window.matchMedia) {
  var leoFilePreference = window.matchMedia("(prefers-reduced-motion: reduce)");
  var finishFileMotion = function (event) {
    if (event.matches)
      leoRunningFileMotion.forEach(function (a) {
        a.finish();
      });
  };
  if (leoFilePreference.addEventListener)
    leoFilePreference.addEventListener("change", finishFileMotion);
  else if (leoFilePreference.addListener)
    leoFilePreference.addListener(finishFileMotion);
}

function leoFileAnim(node, frames, cleanup) {
  var a = node.animate(frames, { duration: LEO_FILE_MS, fill: "both" });
  node._leoMotion = a;
  leoRunningFileMotion.add(a);
  function release() {
    a.oncancel = a.onfinish = null;
    leoRunningFileMotion.delete(a);
    if (node._leoMotion === a) node._leoMotion = null;
    if (cleanup) cleanup();
  }
  a.oncancel = release;
  a.onfinish = function () {
    release();
    a.cancel();
  };
  return a;
}

function leoFileKey(node) {
  return node.getAttribute("data-path") || node._leoFile;
}

function leoFileExit(host, exits, before, opacity, sizes) {
  if (!exits.length) return;
  var layer = document.createElement("div");
  layer.className = host.className;
  layer.setAttribute("aria-hidden", "true");
  layer.setAttribute("inert", "");
  layer.style.cssText =
    "position:relative;display:block;height:0;min-height:0;margin:0;padding:0;border:0;pointer-events:none;z-index:1";
  var sibling = host.id === "grid" ? document.getElementById("page") : host;
  sibling.parentNode.insertBefore(layer, sibling);
  var origin = layer.getBoundingClientRect();
  exits.forEach(function (node) {
    var r = before.get(node),
      key = leoFileKey(node),
      size = sizes.get(node);
    var x = r.left + (r.width - size.width) / 2 - origin.left;
    var y = r.top + (r.height - size.height) / 2 - origin.top;
    var scale = r.width / size.width;
    node.removeAttribute("data-path");
    node.style.cssText =
      "position:absolute;pointer-events:none;animation:none;transition:none;margin:0;transform-origin:center;" +
      "left:" +
      x +
      "px;top:" +
      y +
      "px;width:" +
      size.width +
      "px;height:" +
      size.height +
      "px";
    layer.appendChild(node);
    host._leoExits.set(key, node);
    var a = leoFileAnim(
      node,
      [
        {
          transform: "scale(" + scale + ")",
          opacity: opacity.get(node),
          easing: LEO_POP,
        },
        {
          offset: LEO_PEAK,
          transform: "scale(" + scale * LEO_POP_SCALE + ")",
          opacity: opacity.get(node),
          easing: LEO_SHRINK,
        },
        {
          offset: LEO_GONE,
          transform: "scale(" + LEO_MIN_SCALE + ")",
          opacity: +opacity.get(node) * 0.35,
          easing: LEO_SETTLE,
        },
        {
          offset: LEO_FADE_END,
          transform: "scale(" + LEO_MIN_SCALE + ")",
          opacity: 0,
        },
        { transform: "scale(" + LEO_MIN_SCALE + ")", opacity: 0 },
      ],
      finishExit,
    );
    function finishExit() {
      if (host._leoExits.get(key) === node) host._leoExits.delete(key);
      node.remove();
      if (!layer.firstChild) layer.remove();
    }
    node._leoStopExit = function () {
      a.cancel();
      finishExit();
    };
  });
}

function leoFileMotion(host, removed, mutate, bulk, scroller) {
  if (leoReduced() || !host.animate) {
    mutate();
    return;
  }
  var before = leoFileRects(host, bulk),
    opacity = new Map(),
    interrupted = new Map();
  var exits = removed.filter(function (n) {
    return leoInView(before.get(n));
  });
  if (!host._leoExits) host._leoExits = new Map();
  host._leoExits.forEach(function (node, key) {
    interrupted.set(key, {
      rect: node.getBoundingClientRect(),
      opacity: getComputedStyle(node).opacity,
    });
  });
  var sizes = new Map();
  exits.forEach(function (n) {
    var style = getComputedStyle(n);
    opacity.set(n, style.opacity);
    sizes.set(n, {
      width: parseFloat(style.width),
      height: parseFloat(style.height),
    });
  });
  before.forEach(function (r, n) {
    if (n._leoMotion) opacity.set(n, getComputedStyle(n).opacity);
  });
  before.forEach(function (r, n) {
    if (n._leoMotion) {
      n._leoMotion.cancel();
      n._leoMotion = null;
    }
  });

  var anchor = scroller.style.overflowAnchor;
  scroller.style.overflowAnchor = "none";
  var added = mutate() || [];
  leoFileExit(host, exits, before, opacity, sizes);
  var after = leoFileRects(host, bulk);
  scroller.style.overflowAnchor = anchor;
  var restoring = !removed.length,
    targets = [],
    entrants = new Set(added);
  (restoring ? added : exits).forEach(function (n) {
    var r = (restoring ? after : before).get(n);
    if (leoInView(r)) targets.push(r);
  });
  added.forEach(function (n) {
    var key = leoFileKey(n),
      ghost = host._leoExits.get(key);
    if (ghost) ghost._leoStopExit();
  });
  after.forEach(function (b, n) {
    var a = before.get(n),
      entering = entrants.has(n);
    if ((!entering && !a) || (!leoInView(a) && !leoInView(b))) return;
    var resume = entering && interrupted.get(leoFileKey(n));
    if (entering) a = resume ? resume.rect : b;
    var dx = (a.left + a.right - b.left - b.right) / 2;
    var dy = (a.top + a.bottom - b.top - b.bottom) / 2;
    var sx = a.width / b.width,
      sy = a.height / b.height;
    if (entering) {
      var start = leoPose(
        dx,
        dy,
        resume ? sx : LEO_MIN_SCALE,
        resume ? sy : LEO_MIN_SCALE,
      );
      var alpha = resume ? resume.opacity : 0;
      var frames = [{ transform: start, opacity: alpha, easing: LEO_GROW }];
      if (!resume) {
        frames.push(
          {
            offset: 1 - LEO_FADE_END,
            transform: start,
            opacity: 0,
            easing: LEO_GROW,
          },
          {
            offset: 1 - LEO_GONE,
            transform: start,
            opacity: 0.35,
            easing: LEO_GROW,
          },
        );
      }
      frames.push(
        {
          offset: 1 - LEO_PEAK,
          transform: "scale(" + LEO_POP_SCALE + ")",
          opacity: 1,
          easing: LEO_SETTLE,
        },
        { transform: "none", opacity: 1 },
      );
      leoFileAnim(n, frames);
      return;
    }
    var from = restoring ? b : a;
    var push = leoNudge(from, targets);
    if (
      !dx &&
      !dy &&
      !push.x &&
      !push.y &&
      push.sx === 1 &&
      push.sy === 1 &&
      sx === 1 &&
      sy === 1 &&
      !opacity.has(n)
    )
      return;
    var peak = leoPose(
      (restoring ? 0 : dx) + push.x,
      (restoring ? 0 : dy) + push.y,
      (restoring ? 1 : sx) * push.sx,
      (restoring ? 1 : sy) * push.sy,
    );
    var first = {
      transform: leoPose(dx, dy, sx, sy),
      easing: restoring ? LEO_SETTLE : LEO_POP,
    };
    var end = { transform: "none" };
    if (opacity.has(n) && +opacity.get(n) < 1) {
      first.opacity = opacity.get(n);
      end.opacity = 1;
    }
    var spring = restoring
      ? { offset: 1 - LEO_PEAK, transform: peak, easing: LEO_SETTLE }
      : { offset: LEO_PEAK, transform: peak, easing: LEO_SHRINK };
    leoFileAnim(n, [first, spring, end]);
  });
}

function pathOf(n) {
  return cur ? cur + "/" + n : n;
}
function pathSet(paths) {
  var m = Object.create(null);
  paths.forEach(function (p) {
    m[p] = 1;
  });
  return m;
}
function updStat() {
  var vis = all.filter(function (x) {
      return !_pendDel.has(pathOf(x.name));
    }),
    d = 0;
  vis.forEach(function (x) {
    if (x.is_dir) d++;
  });
  document.getElementById("st-txt").textContent =
    cnt(d, "folder") + ", " + cnt(vis.length - d, "file");
}

function gridRemove(paths, animate) {
  var grid = document.getElementById("grid"),
    want = pathSet(paths),
    kids = grid.children,
    gone = [],
    i;
  for (i = 0; i < kids.length; i++) {
    var dp = kids[i].getAttribute("data-path");
    if (dp && want[dp]) gone.push(kids[i]);
  }
  var drawn = _rPos,
    dropped = 0,
    kept = [];
  _rItems.forEach(function (it, k) {
    if (want[pathOf(it.name)]) {
      if (k < drawn) dropped++;
    } else kept.push(it);
  });
  _rItems = kept;
  _rPos = Math.max(0, drawn - dropped);
  updStat();
  if (!gone.length) {
    if (!_rItems.length) render(all);
    return;
  }
  var run = function () {
    gone.forEach(function (n) {
      n.remove();
    });
    if (!_rItems.length) {
      render(all);
      var empty = grid.querySelector(".empty");
      if (animate && empty && empty.animate && !leoReduced()) {
        empty.animate(
          [{ opacity: 0 }, { opacity: 0, offset: 0.65 }, { opacity: 1 }],
          { duration: LEO_FILE_MS, fill: "backwards" },
        );
      }
    }
  };
  if (animate)
    leoFileMotion(
      grid,
      gone,
      run,
      gone.length > 1,
      document.scrollingElement || document.documentElement,
    );
  else run();
  if (_rItems.length) requestAnimationFrame(fillMore);
}

function gridRestore(paths, animate) {
  var grid = document.getElementById("grid");
  var scroller = document.scrollingElement || document.documentElement;
  if (!_rItems.length || grid.querySelector(".empty")) {
    var rebuild = function () {
      render(all);
      fillMore();
      var nodes = Array.from(grid.querySelectorAll(".item"));
      nodes.forEach(function (n) {
        n.style.animation = "none";
      });
      return nodes;
    };
    if (animate) leoFileMotion(grid, [], rebuild, paths.length > 1, scroller);
    else rebuild();
    updStat();
    return;
  }
  var f = sortedView(all),
    want = pathSet(paths),
    back = 0,
    ins = [],
    k;
  f.forEach(function (it) {
    if (want[pathOf(it.name)]) back++;
  });
  var allDrawn = _rPos >= f.length - back,
    added = 0;
  for (k = 0; k < f.length; k++) {
    if (!want[pathOf(f[k].name)]) continue;
    if (!allDrawn && k >= _rPos + added) continue;
    ins.push({ it: f[k], at: k });
    added++;
  }
  _rItems = f;
  _rPos += added;
  updStat();
  if (!ins.length) return;
  var nodes = [];
  var run = function () {
    ins.forEach(function (x) {
      var tmp = document.createElement("div");
      tmp.innerHTML = itemHtml(x.it, x.at, false);
      var n = tmp.firstChild;
      n.style.animation = "none";
      grid.insertBefore(n, grid.children[x.at] || null);
      nodes.push(n);
    });
    thWatch(grid);
    return nodes;
  };
  if (animate) leoFileMotion(grid, [], run, ins.length > 1, scroller);
  else run();
  requestAnimationFrame(fillMore);
}

function softDelete(paths, msg, onUndo) {
  paths.forEach(function (p) {
    _pendDel.add(p);
  });
  var job = { paths: paths, timer: 0, dir: cur };
  _pendJobs.push(job);
  var viewing = document.getElementById("viewer").classList.contains("show");
  gridRemove(paths, !viewing);
  updateSelbar();
  setTimeout(function () {
    toast(msg, "ok", {
      icon: "bi-trash3",
      undo: function () {
        clearTimeout(job.timer);
        var ji = _pendJobs.indexOf(job);
        if (ji >= 0) _pendJobs.splice(ji, 1);
        paths.forEach(function (p) {
          _pendDel.delete(p);
        });
        var open = document.getElementById("viewer").classList.contains("show");
        if (cur === job.dir) gridRestore(paths, !open);
        if (onUndo) {
          try {
            onUndo();
          } catch (e) {}
        }
        setTimeout(function () {
          toast("Restored " + cnt(paths.length, "item"), "ok");
        }, POPUP_LAG);
      },
    });
  }, POPUP_LAG);
  job.timer = setTimeout(
    function () {
      commitDelete(job);
    },
    UNDO_MS + POPUP_LAG + 40,
  );
}
async function commitDelete(job) {
  var i = _pendJobs.indexOf(job);
  if (i < 0) return;
  _pendJobs.splice(i, 1);
  var bad = false;
  try {
    var d = await (
      await apiFetch(api("/api/delete_bulk"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: job.paths }),
      })
    ).json();
    if (d.errors && d.errors.length) {
      bad = true;
      toast(
        (d.deleted
          ? "Deleted " +
            cnt(d.deleted, "item") +
            ", " +
            d.errors.length +
            " failed. "
          : "Can\u2019t delete " + cnt(d.errors.length, "item") + ". ") +
          failDetail(d.errors, d.error_reasons),
        "er",
        { ms: 4000, wrap: true },
      );
    }
  } catch (e) {
    bad = true;
    toast("Delete failed: " + e.message, "er");
  }
  var here = cur === job.dir;
  if (!bad && here) {
    var gone = pathSet(job.paths);
    all = all.filter(function (x) {
      return !gone[pathOf(x.name)];
    });
    _listSig = listSig(cur, all);
  }
  job.paths.forEach(function (p) {
    _pendDel.delete(p);
  });
  if (bad && here) softReload(true);
  else if (here) updStat();
}
window.addEventListener("pagehide", function () {
  _pendJobs.forEach(function (j) {
    clearTimeout(j.timer);
    try {
      navigator.sendBeacon(
        api("/api/delete_bulk"),
        new Blob([JSON.stringify({ items: j.paths })], {
          type: "application/json",
        }),
      );
    } catch (e) {}
  });
  _pendJobs = [];
});
function cSel() {
  if (!ct) return;
  hCtx();
  if (!selMode) {
    selMode = true;
    updateSelBtn();
    updateSelbar();
    render(all);
  }
  selected.add(ct.fp);
  updateSelbar();
  var card = document.querySelector('[data-path="' + CSS.escape(ct.fp) + '"]');
  if (card) card.classList.add("selected");
}

async function bulkDelete() {
  if (!selected.size) {
    toast("Nothing selected", "er");
    return;
  }
  var items = [...selected];
  var g = await guardCheck(items);
  if (g.bad.length) {
    guardToast(g, "delete");
    deselectPaths(g.bad);
    items = g.ok;
    if (!items.length) return;
  }
  if (!confirm("Delete " + cnt(items.length, "item") + "?")) return;
  selected.clear();
  selMode = false;
  updateSelBtn();
  updateSelbar();
  softDelete(items, "Deleted " + cnt(items.length, "item"));
}

function sizeOfPath(fp) {
  var e = all.find(function (x) {
    return (cur ? cur + "/" + x.name : x.name) === fp;
  });
  return e && !e.is_dir ? e.size : 0;
}
function downloadFile(fp, name) {
  triggerDownload(api("/api/download?path=" + encodeURIComponent(fp)), name);
}

async function bulkDownload() {
  var items = [...selected];
  if (!items.length) {
    toast("Nothing selected", "er");
    return;
  }
  hCtxMulti();

  if (items.length === 1) {
    var onlyItem = items[0];
    var nm = onlyItem.split("/").pop();
    var entry = all.find(function (x) {
      return (cur ? cur + "/" + x.name : x.name) === onlyItem;
    });
    if (entry && !entry.is_dir) {
      downloadFile(onlyItem, nm, entry.size);
      clearSelection();
      return;
    }
  }

  var zipName = (cur ? cur.split("/").pop() : "selection") || "selection";
  await _singleZipDownload(items, zipName);
}

function triggerDownload(url, filename) {
  handOffDownload(url, filename);
}

function handOffDownload(href, filename) {
  var a = document.createElement("a");
  a.href = href;
  a.download = filename || "download";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  setTimeout(function () {
    a.remove();
  }, 1000);
}

async function viewerDel() {
  if (!vPath) return;
  var g = await guardCheck([vPath]);
  if (g.bad.length) {
    guardToast(g, "delete");
    return;
  }
  if (!vPath) return;
  viewerDelNow();
}
function viewerDelNow() {
  if (!vPath) return;
  var fp = vPath,
    nm = fp.split("/").pop(),
    dirAtDel = cur;
  var kind = isImg(nm) ? isImg : isVid(nm) ? isVid : isAud(nm) ? isAud : null;
  var next = null,
    nextDir = 1;
  if (kind) {
    var l = sortedView(all)
      .filter(function (f) {
        return !f.is_dir && kind(f.name);
      })
      .map(function (f) {
        return f.name;
      });
    var i = l.indexOf(nm);
    if (i >= 0) {
      if (i < l.length - 1) {
        next = l[i + 1];
        nextDir = 1;
      } else if (i > 0) {
        next = l[i - 1];
        nextDir = -1;
      }
    }
  }
  var vApi = _vwApi,
    res = null;
  if (vApi && vApi.remove) {
    try {
      res = vApi.remove(nm);
    } catch (e) {
      res = null;
    }
  }
  if (res && res.alreadyClosing) return;
  softDelete([fp], 'Deleted "' + nm + '"', function () {
    if (cur !== dirAtDel) return;
    var open = gid("viewer").classList.contains("show");
    if (open && res && (!res.empty || res.closing) && vApi && _vwApi === vApi) {
      vApi.restore(nm, res.at);
      return;
    }
    openViewer(nm, open && next ? -nextDir : 0, res && res.empty && isAud(nm));
  });
  if (res && !res.empty) return;
  if (res && res.empty) {
    if (!res.closing) closeViewer();
    return;
  }
  if (next) openViewer(next, nextDir);
  else closeViewer();
}

function viewerDl() {
  if (!vPath) return;
  downloadFile(vPath, vPath.split("/").pop(), sizeOfPath(vPath));
}

var _vc = { id: 0, t: 0 };
function vcState(s) {
  var b = document.getElementById("vcopy");
  if (!b) return;
  b.setAttribute("data-s", s);
  b.setAttribute("aria-busy", s === "load" ? "true" : "false");
}
function vcReset() {
  _vc.id++;
  clearTimeout(_vc.t);
  vcState("idle");
}
function vcTry(path) {
  var ctrl = new AbortController(),
    timer = setTimeout(function () {
      ctrl.abort();
    }, 8000);
  return apiFetch(
    api("/api/streamlink?path=" + encodeURIComponent(path) + fvq(path)),
    { cache: "no-store", signal: ctrl.signal },
  )
    .then(function (r) {
      return r.ok ? r.json() : {};
    })
    .then(function (d) {
      clearTimeout(timer);
      return (d && d.url) || "";
    })
    .catch(function (e) {
      clearTimeout(timer);
      return "";
    });
}
async function viewerCopyLink() {
  var b = document.getElementById("vcopy");
  if (!b || !vPath || b.getAttribute("data-s") === "load") return;
  var path = vPath,
    nm = path.split("/").pop();
  if (!isVid(nm)) return;
  var id = ++_vc.id,
    t0 = Date.now(),
    url = "",
    copied = false,
    why = "";
  clearTimeout(_vc.t);
  vcState("load");
  url = await vcTry(path);
  if (!url) {
    await new Promise(function (r) {
      setTimeout(r, 500);
    });
    url = await vcTry(path);
  }
  if (url) {
    try {
      copied = await lpCopy(url);
    } catch (e) {
      copied = false;
    }
  } else
    why = "Leo could not reach the server. Check the connection or restart Leo";
  var left = 380 - (Date.now() - t0);
  if (left > 0)
    await new Promise(function (r) {
      setTimeout(r, left);
    });
  if (_vc.id === id) {
    vcState(copied ? "ok" : "err");
    _vc.t = setTimeout(
      function () {
        if (_vc.id === id) vcState("idle");
      },
      copied ? 1800 : 2200,
    );
  }
  var hostPort = url ? url.replace(/^https?:\/\/([^\/]+).*$/, "$1") : "";
  if (copied) {
    toast(
      "Stream link copied. Works only on the same network as the host PC (" +
        hostPort +
        ") and expires in 12 hours.",
      "ok",
      { icon: "bi-check-circle", wrap: true, ms: 4500 },
    );
  } else if (url) {
    toast("Stream link is ready but could not be copied automatically.", "er", {
      icon: "bi-exclamation-triangle",
      wrap: true,
      ms: 5500,
    });
    try {
      window.prompt("Copy the stream link (works for 12 hours):", url);
    } catch (e) {}
  } else {
    toast("Could not create the stream link. " + why, "er", {
      icon: "bi-exclamation-triangle",
      wrap: true,
      ms: 5500,
    });
  }
}

async function showMoveModal(itemPath, crumb) {
  var want = itemPath ? [itemPath] : [...selected];
  if (!want.length) {
    toast("Nothing selected", "er");
    return;
  }
  var g = await guardCheck(want, undefined, !!crumb);
  if (g.bad.length) {
    guardToast(g, "move");
    if (!itemPath) deselectPaths(g.bad);
    if (!g.ok.length) return;
  }
  moveItems = g.ok;
  _moveCrumb = crumb ? itemPath : "";
  if (!_moveHist) {
    _moveHist = true;
    history.pushState(
      { path: cur, leoNav: true, navIndex: _navIndex, move: 1 },
      "",
      location.href,
    );
  }
  moveDest = crumb ? folderParent(itemPath) : cur;
  var srch = document.getElementById("move-search");
  if (srch) srch.value = "";
  var nf = document.getElementById("move-new-folder");
  if (nf) nf.value = "";
  loadMoveList(moveDest);
  document.getElementById("moveov").classList.add("show");
}
var _moveAllDirs = [];

var _mvSeq = 0;
async function loadMoveList(p, dir) {
  var list = document.getElementById("move-list"),
    my = ++_mvSeq;
  var srch = document.getElementById("move-search");
  if (srch) srch.value = "";
  if (!list.children.length)
    list.innerHTML =
      '<div class="mv-msg"><i class="bi bi-hourglass-split"></i> Loading...</div>';
  list.classList.add("busy");
  try {
    var d = await (
      await apiFetch(api("/api/files?path=" + encodeURIComponent(p)))
    ).json();
    if (my !== _mvSeq) return;
    _moveAllDirs = (d.items || []).filter(function (x) {
      return x.is_dir;
    });
    moveDest = p;
    renderMoveList(p, _moveAllDirs, "", dir || "fade");
    document.getElementById("move-cur-path").textContent = p || "Root";
  } catch (e) {
    if (my === _mvSeq)
      list.innerHTML =
        '<div class="mv-msg" style="color:var(--dan)">' +
        esc(e.message) +
        "</div>";
  } finally {
    if (my === _mvSeq) list.classList.remove("busy");
  }
}

function renderMoveList(p, dirs, qfilter, dir) {
  var list = document.getElementById("move-list");
  var filtered = qfilter
    ? dirs.filter(function (x) {
        return x.name.toLowerCase().includes(qfilter.toLowerCase());
      })
    : dirs;
  var html = "";
  if (p && !qfilter) {
    var par = p.split("/");
    par.pop();
    html +=
      '<div class="move-item mv-up" data-path="' +
      encodeURIComponent(par.join("/")) +
      '">' +
      '<i class="bi bi-arrow-up-circle" style="color:var(--acc)"></i>' +
      '<span style="color:var(--acc)">.. Go Up</span></div>';
  }
  if (!filtered.length) {
    html +=
      '<div class="mv-msg">' +
      (qfilter
        ? "No folders matching &quot;" + esc(qfilter) + "&quot;"
        : "No subfolders here") +
      "</div>";
  }
  filtered.forEach(function (item) {
    var fp = p ? p + "/" + item.name : item.name;
    var active = moveDest === fp ? " active" : "";
    html +=
      '<div class="move-item mv-sel' +
      active +
      '" data-path="' +
      encodeURIComponent(fp) +
      '">' +
      '<i class="bi bi-folder-fill" style="color:var(--acc)"></i>' +
      '<span style="flex:1">' +
      esc(item.name) +
      "</span>" +
      '<i class="bi bi-chevron-right move-nav mv-nav" data-path="' +
      encodeURIComponent(fp) +
      '"></i>' +
      "</div>";
  });
  list.classList.remove("mv-fwd", "mv-back", "mv-fade");
  list.innerHTML = html;
  list.scrollTop = 0;
  if (dir) {
    void list.offsetWidth;
    list.classList.add("mv-" + dir);
  }
  list.querySelectorAll(".mv-up").forEach(function (el) {
    el.onclick = function () {
      loadMoveList(decodeURIComponent(el.dataset.path), "back");
    };
  });
  list.querySelectorAll(".mv-sel").forEach(function (el) {
    el.onclick = function () {
      selectMoveDest(decodeURIComponent(el.dataset.path));
    };
  });
  list.querySelectorAll(".mv-nav").forEach(function (el) {
    el.onclick = function (e) {
      e.stopPropagation();
      loadMoveList(decodeURIComponent(el.dataset.path), "fwd");
    };
  });
}
function filterMoveList() {
  var srch = document.getElementById("move-search");
  renderMoveList(moveDest, _moveAllDirs, srch ? srch.value : "");
}

function selectMoveDest(p) {
  moveDest = p;
  loadMoveList(p, "fwd");
}

async function mkDirInMove() {
  var inp = document.getElementById("move-new-folder");
  var n = inp ? inp.value.trim() : "";
  if (!n) {
    var bx = inp.closest(".move-new-inp") || inp;
    flagBad(inp, "Enter a folder name", bx, bx.closest(".move-new-row") || bx);
    return;
  }
  var newPath = moveDest ? moveDest + "/" + n : n;
  try {
    var d = await (
      await apiFetch(api("/api/mkdir?path=" + encodeURIComponent(newPath)), {
        method: "POST",
      })
    ).json();
    if (d.success) {
      inp.value = "";
      toast("Folder '" + n + "' created", "ok");
      await loadMoveList(moveDest);
      var fp = newPath;
      moveDest = fp;
      var card = document.querySelector('[data-path="' + CSS.escape(fp) + '"]');
      if (card) card.classList.add("active");
    } else toast(d.error || "Error", "er", { wrap: true, ms: 4000 });
  } catch (e) {
    toast(e.message, "er");
  }
}

async function doMove() {
  var dest = moveDest,
    crumbMove = _moveCrumb;
  if (!moveItems.length) {
    closeMoveModal();
    return;
  }
  try {
    var r = await apiFetch(api("/api/move"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: moveItems, dest: dest }),
    });
    var d = await r.json();
    if (!r.ok || !d.success) {
      toast(d.error || "Move failed", "er", { wrap: true, ms: 4500 });
      return;
    }
    var movedPaths = d.moved_items || [],
      already = d.already || 0,
      errors = d.errors || [];
    var msg,
      why = d.error_reasons || {};
    if (!d.moved && already && !errors.length) {
      msg =
        "The " +
        (already === 1 ? "item is" : "items are") +
        " already in the selected location.";
    } else if (errors.length) {
      var detail = failDetail(errors, why);
      msg =
        (d.moved
          ? "Moved " + cnt(d.moved, "item") + ", " + errors.length + " failed. "
          : "Can\u2019t move " + cnt(errors.length, "item") + ". ") + detail;
      if (d.rolled_back)
        msg +=
          " " +
          cnt(d.rolled_back, "item") +
          " already moved " +
          (d.rolled_back === 1 ? "was" : "were") +
          " put back.";
      if (already) msg += " " + already + " already in the selected location.";
    } else {
      msg = "Moved " + cnt(d.moved, "item");
      if (already) msg += "; " + already + " already in the selected location";
    }
    toast(
      msg,
      errors.length ? "er" : "ok",
      errors.length ? { ms: 4000, wrap: true } : undefined,
    );
    var selectionCleared = false;
    if (!crumbMove && d.moved > 0 && dest !== cur) {
      var gone = false;
      var viewing = document
        .getElementById("viewer")
        .classList.contains("show");
      var movedSet = pathSet(movedPaths);
      if (
        viewing &&
        typeof _vwApi !== "undefined" &&
        _vwApi &&
        _vwApi.kind === "aud"
      ) {
        movedPaths.forEach(function (p) {
          var r = _vwApi && _vwApi.remove(p.split("/").pop());
          if (r && r.empty) gone = true;
        });
      }
      all = all.filter(function (x) {
        return !movedSet[pathOf(x.name)];
      });
      _listSig = listSig(cur, all);
      var selectedBeforeMove = [...selected];
      selected.clear();
      selMode = false;
      updateSelBtn();
      updateSelbar();
      selectionCleared = true;
      selectedBeforeMove.forEach(function (p) {
        if (movedSet[p]) return;
        var card = document.querySelector(
          '[data-path="' + CSS.escape(p) + '"]',
        );
        if (card) card.classList.remove("selected");
      });
      gridRemove(movedPaths, !viewing);
      if (gone) closeViewer();
    }
    if (!selectionCleared) clearSelection();
    closeMoveModal();
    if (crumbMove && d.moved > 0) load(folderParent(crumbMove));
  } catch (e) {
    toast(e.message, "er");
  }
}
function closeMoveModal(fromPop) {
  document.getElementById("moveov").classList.remove("show");
  if (_moveHist) {
    _moveHist = false;
    if (fromPop !== true) histBackFor("move");
  }
}

function toggleUp() {
  var z = document.getElementById("upz");
  if (!z.classList.contains("on") && lockedBlock()) return;
  z.classList.toggle("on");
}

function dropF(e) {
  e.preventDefault();
  document.getElementById("upz").classList.remove("ov");
  var dropDir = cur;
  var items = e.dataTransfer.items;
  if (items && items.length) {
    var fileList = [],
      promises = [];
    for (var i = 0; i < items.length; i++) {
      var entry = items[i].webkitGetAsEntry && items[i].webkitGetAsEntry();
      if (entry) promises.push(traverseEntry(entry, "", fileList));
    }
    Promise.all(promises).then(function () {
      startUpload(fileList, dropDir);
    });
  } else {
    startUpload(
      Array.from(e.dataTransfer.files).map(function (f) {
        return { file: f, rel: f.name };
      }),
      dropDir,
    );
  }
}
function traverseEntry(entry, base, list) {
  return new Promise(function (resolve) {
    if (entry.isFile) {
      entry.file(function (f) {
        list.push({
          file: f,
          rel: base ? base + "/" + entry.name : entry.name,
        });
        resolve();
      });
    } else if (entry.isDirectory) {
      var reader = entry.createReader(),
        all2 = [];
      function readAll() {
        reader.readEntries(function (entries) {
          if (!entries.length) {
            Promise.all(all2).then(resolve);
            return;
          }
          entries.forEach(function (e2) {
            all2.push(
              traverseEntry(
                e2,
                base ? base + "/" + entry.name : entry.name,
                list,
              ),
            );
          });
          readAll();
        });
      }
      readAll();
    } else resolve();
  });
}
function upFilesInput(input) {
  var list = [];
  for (var i = 0; i < input.files.length; i++) {
    var f = input.files[i];
    list.push({ file: f, rel: f.webkitRelativePath || f.name });
  }
  input.value = "";
  startUpload(list);
}

var XF_VISIBLE = 1,
  XF_MAX_UP = 1e9;
var _xf = {
  jobs: [],
  seq: 0,
  built: false,
  root: null,
  hid: null,
  hidIn: null,
  vis: null,
  more: null,
  moreN: null,
  moreR: null,
  moreIc: null,
  open: false,
  timer: 0,
  lastWatch: 0,
};
var _upLastVis = Date.now();
document.addEventListener("visibilitychange", function () {
  _upLastVis = Date.now();
});

function xfSetTxt(node, t) {
  if (node._t !== t) {
    node._t = t;
    node.textContent = t;
  }
}
function xfEta(sec) {
  if (!isFinite(sec) || sec < 0) return "ETA ...";
  if (sec < 2) return "ETA 1s";
  return ftime(sec).replace(/^ · /, "");
}
function xfLeaf(dir) {
  return dir ? dir.split("/").pop() : "Home";
}
function xfPlace(dir) {
  return dir ? dir.split("/").join(" \u203a ") : "Home";
}

function xfBuild() {
  if (_xf.built) return;
  var root = document.getElementById("xfer");
  root.innerHTML =
    '<button type="button" class="xf-more" aria-expanded="false" aria-label="Show or hide all transfers">' +
    '<span class="xf-chev-wrap"><span class="xf-chev" aria-hidden="true"><svg class="xf-ci xf-up" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 10.25 8 5.75l4.5 4.5"/></svg><svg class="xf-ci xf-dn" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 5.75 8 10.25l4.5-4.5"/></svg></span></span>' +
    '<span class="xf-more-n"></span><span class="xf-more-r"></span></button>' +
    '<div class="xf-clip"><div class="xf-list"></div></div>';
  _xf.root = root;
  _xf.more = root.querySelector(".xf-more");
  _xf.moreN = root.querySelector(".xf-more-n");
  _xf.moreR = root.querySelector(".xf-more-r");
  _xf.clip = root.querySelector(".xf-clip");
  _xf.list = root.querySelector(".xf-list");
  _xf.h = null;
  _xf.more.addEventListener("click", xfToggle);
  _xf.clip.addEventListener("transitionend", function (e) {
    if (e.target === _xf.clip && e.propertyName === "height") xfScrollFlag();
  });
  try {
    if (window.ResizeObserver) {
      new ResizeObserver(function () {
        xfSize();
      }).observe(_xf.list);
      var raf = 0;
      new ResizeObserver(function () {
        if (raf) return;
        raf = requestAnimationFrame(function () {
          raf = 0;
          var tc = document.getElementById("tc");
          if (tc)
            tc.style.setProperty(
              "--xfer-h",
              Math.ceil(root.getBoundingClientRect().height) + "px",
            );
        });
      }).observe(root);
    }
  } catch (e) {}
  window.addEventListener("resize", function () {
    xfSize();
  });
  _xf.built = true;
}

function xfRow(j) {
  var row = document.createElement("div");
  row.className = "xf-row " + j.kind;
  row.innerHTML =
    '<div class="xf-top"><i class="bi ' +
    (j.kind === "up" ? "bi-cloud-arrow-up" : "bi-file-earmark-zip") +
    ' xf-ic"></i>' +
    '<span class="xf-msg"></span><span class="xf-pct"></span>' +
    '<button type="button" class="xf-r" title="Pause" aria-label="Pause"><i class="bi bi-pause-fill"></i><i class="bi bi-play-fill"></i></button>' +
    '<button type="button" class="xf-x" title="Cancel"><i class="bi bi-x-lg"></i></button></div>' +
    '<div class="xf-where"><i class="bi bi-folder2"></i><span></span></div>' +
    '<div class="xf-bar"><div class="xf-fill"></div></div>' +
    '<div class="xf-sub"><span class="stc stc-a"><span class="st0"></span><span class="stsep">&nbsp;/&nbsp;</span><span class="st1"></span></span>' +
    '<span class="stc stc-b"></span><span class="stc stc-c"></span><span class="xf-plain"></span></div>';
  row.classList.add("in");
  setTimeout(function () {
    row.classList.remove("in");
  }, 320);
  j.r = {
    row: row,
    ic: row.querySelector(".xf-ic"),
    msg: row.querySelector(".xf-msg"),
    pct: row.querySelector(".xf-pct"),
    where: row.querySelector(".xf-where span"),
    whereBox: row.querySelector(".xf-where"),
    fill: row.querySelector(".xf-fill"),
    sub: row.querySelector(".xf-sub"),
    a0: row.querySelector(".st0"),
    a1: row.querySelector(".st1"),
    b: row.querySelector(".stc-b"),
    c: row.querySelector(".stc-c"),
    pl: row.querySelector(".xf-plain"),
    x: row.querySelector(".xf-x"),
    rs: row.querySelector(".xf-r"),
  };
  j.r.x.addEventListener("click", function () {
    if (j.cancel) j.cancel();
  });
  j.r.rs.addEventListener("click", function () {
    if (j.user) {
      if (j.resume) j.resume(true);
    } else if (j.pause) j.pause("Paused", true);
  });
  return row;
}

function xfFlags() {
  _uploading = _xf.jobs.some(function (j) {
    return j.kind === "up";
  });
  _zipping = _xf.jobs.some(function (j) {
    return j.kind === "zip";
  });
  var tc = document.getElementById("tc");
  if (tc) tc.classList.toggle("up-active", _xf.jobs.length > 0);
}

function xfLive(host) {
  return [].filter.call(host.children, function (c) {
    return !c.classList.contains("xf-leave");
  });
}
function xfRows() {
  return xfLive(_xf.list);
}
function xfScrollFlag() {
  var rows = xfRows(),
    full = 0;
  rows.forEach(function (r) {
    full += r.offsetHeight;
  });
  _xf.clip.classList.toggle(
    "scroll",
    !!(_xf.open && rows.length > 1 && full > xfCap()),
  );
}
function xfCap() {
  return Math.max(160, Math.min(window.innerHeight * 0.5, 420));
}

var XF_EASE = "cubic-bezier(.2,.8,.2,1)";
function xfSetH(h, instant) {
  var clip = _xf.clip;
  if (instant) {
    clip.style.transition = "none";
    clip.style.height = h + "px";
    void clip.offsetHeight;
    clip.style.transition = "";
  } else clip.style.height = h + "px";
}
function xfSettle() {
  var a = _xf.anim;
  if (!a) return;
  _xf.anim = null;
  if (_xf.pendH != null) {
    xfSetH(_xf.pendH, true);
    _xf.pendH = null;
  }
  try {
    a.cancel();
  } catch (e) {}
  xfScrollFlag();
}
function xfFlip(h) {
  var dh = h - _xf.h,
    root = _xf.root,
    a;
  _xf.h = h;
  if (dh > 0) {
    xfSetH(h, true);
    a = root.animate(
      [
        { transform: "translate3d(0," + dh + "px,0)" },
        { transform: "translate3d(0,0,0)" },
      ],
      { duration: 320, easing: XF_EASE },
    );
    _xf.anim = a;
    a.onfinish = a.oncancel = function () {
      if (_xf.anim === a) {
        _xf.anim = null;
        xfScrollFlag();
      }
    };
  } else {
    _xf.clip.classList.remove("scroll");
    _xf.clip.scrollTop = 0;
    _xf.pendH = h;
    a = root.animate(
      [
        { transform: "translate3d(0,0,0)" },
        { transform: "translate3d(0," + -dh + "px,0)" },
      ],
      { duration: 260, easing: "cubic-bezier(.4,0,.2,1)", fill: "forwards" },
    );
    _xf.anim = a;
    a.onfinish = function () {
      if (_xf.anim === a) xfSettle();
    };
  }
}
function xfToggle() {
  if (!_xf.built || _xf.jobs.length < 2) return;
  xfSettle();
  _xf.open = !_xf.open;
  _xf.flip = true;
  xfLayout();
}
function xfSize() {
  if (!_xf.built || !_xf.jobs.length) return;
  var flip = _xf.flip;
  _xf.flip = false;
  if (_xf.anim && !flip) xfSettle();
  var rows = xfRows(),
    full = 0;
  rows.forEach(function (r) {
    full += r.offsetHeight;
  });
  var one = rows.length ? rows[0].offsetHeight : 0;
  var open = _xf.open && rows.length > 1;
  var h = open ? Math.min(full, xfCap()) : one;
  if (!open && !_xf.anim) _xf.clip.classList.remove("scroll");
  if (h === _xf.h) {
    if (open && !_xf.anim) xfScrollFlag();
    return;
  }
  if (flip && _xf.h != null && !leoReduced() && _xf.root.animate) {
    xfFlip(h);
    return;
  }
  var instant = _xf.h == null || leoReduced();
  xfSetH(h, instant);
  if (instant && open) xfScrollFlag();
  _xf.h = h;
}

function xfLayout() {
  if (!_xf.built) return;
  var jobs = _xf.jobs,
    n = jobs.length;
  if (n < 2) _xf.open = false;
  var live = xfRows();
  for (var i = 0; i < n; i++) {
    var el = jobs[n - 1 - i].r.row;
    if (live[i] !== el) {
      _xf.list.insertBefore(el, live[i] || null);
      live = xfRows();
    }
  }
  var hasUp = jobs.some(function (j) {
      return j.kind === "up";
    }),
    hasZip = jobs.some(function (j) {
      return j.kind === "zip";
    });
  if (n > 0)
    _xf.root.setAttribute(
      "data-kind",
      hasUp && hasZip ? "mix" : hasZip ? "zip" : "up",
    );
  _xf.more.style.display = n > 1 ? "" : "none";
  xfSetTxt(_xf.moreN, n + " transfers");
  xfSetTxt(_xf.moreR, _xf.open ? "Hide" : "+" + (n - 1) + " more");
  _xf.more.setAttribute("aria-expanded", _xf.open ? "true" : "false");
  if (n > 0) {
    clearTimeout(_xf.outT);
    _xf.root.classList.remove("out");
  }
  _xf.root.classList.toggle("on", n > 0 || _xf.root.classList.contains("out"));
  xfFlags();
  xfSize();
}

function xfAdd(j) {
  xfBuild();
  j.id = ++_xf.seq;
  j.bytes = j.bytes || 0;
  j.total = j.total || 0;
  j.samples = [];
  j.sp = 0;
  j.lastBytes = j.bytes;
  j.lastMove = Date.now();
  var row = xfRow(j);
  j.r.where.textContent = j.where || "";
  j.r.whereBox.style.display = j.where ? "" : "none";
  _xf.jobs.push(j);
  xfLayout();
  if (!_xf.timer) _xf.timer = setInterval(xfTick, 250);
  xfPaintJob(j, Date.now());
}

function xfFold(row) {
  row.classList.add("xf-leave");
  if (!row.animate || leoReduced()) {
    if (row.parentNode) row.parentNode.removeChild(row);
    return;
  }
  var h = row.offsetHeight;
  row.style.overflow = "hidden";
  row.style.pointerEvents = "none";
  var a = row.animate(
    [
      { height: h + "px", opacity: 1 },
      {
        height: "0px",
        opacity: 0,
        paddingTop: "0px",
        paddingBottom: "0px",
        borderBottomWidth: "0px",
      },
    ],
    { duration: 260, easing: "cubic-bezier(.4,0,.2,1)", fill: "forwards" },
  );
  a.onfinish = a.oncancel = function () {
    if (row.parentNode) row.parentNode.removeChild(row);
  };
}
function xfRemove(j) {
  var i = _xf.jobs.indexOf(j);
  if (i < 0) return;
  _xf.jobs.splice(i, 1);
  var row = j.r.row;
  if (!_xf.jobs.length) {
    if (_xf.timer) {
      clearInterval(_xf.timer);
      _xf.timer = 0;
    }
    row.classList.add("xf-leave");
    _xf.root.classList.add("out");
    xfLayout();
    clearTimeout(_xf.outT);
    _xf.outT = setTimeout(function () {
      if (row.parentNode) row.parentNode.removeChild(row);
      if (_xf.jobs.length) return;
      _xf.root.classList.remove("on", "out");
      _xf.h = null;
      _xf.open = false;
      _xf.clip.classList.remove("scroll");
    }, 260);
    return;
  }
  xfFold(row);
  xfLayout();
}

function xfPaintJob(j, now) {
  var r = j.r;
  var rs = !!j.user,
    vis = j.kind !== "up" || j.state === "run";
  if (r.rs._on !== rs) {
    r.rs._on = rs;
    r.rs.classList.toggle("on", rs);
    var t = rs ? "Resume" : "Pause";
    r.rs.title = t;
    r.rs.setAttribute("aria-label", t);
  }
  if (r.rs._vis !== vis) {
    r.rs._vis = vis;
    r.rs.classList.toggle("off", !vis);
  }
  if (j.meter) {
    var s = j.samples,
      speedBytes = j.kind === "up" ? j.sentBytes : j.bytes;
    if (!s.length) {
      j.runAt = now;
      j.runB0 = j.bytes;
      j.eta = NaN;
      j.etaAt = now;
      j.l = [];
    }
    s.push([now, speedBytes]);
    j.l.push([now, j.bytes]);
    var wnd = j.kind === "up" ? 12000 : 6000;
    while (s.length > 2 && now - s[0][0] > wnd) s.shift();
    while (j.l.length > 2 && now - j.l[0][0] > 15000) j.l.shift();
    var dt = (now - s[0][0]) / 1000;
    var win = dt > 0.4 ? Math.max(0, (speedBytes - s[0][1]) / dt) : j.sp;
    j.sp = j.sp ? j.sp * 0.6 + win * 0.4 : win;
    if (j.bytes !== j.lastBytes) {
      j.lastBytes = j.bytes;
      j.lastMove = now;
    }
    var ld = (now - j.l[0][0]) / 1000,
      lw = ld > 1 ? (j.bytes - j.l[0][1]) / ld : j.sp;
    var run = (now - j.runAt) / 1000,
      avg = run > 3 ? (j.bytes - j.runB0) / run : lw;
    j.esp = run > 8 ? lw * 0.6 + avg * 0.4 : lw || avg;
  }
  xfSetTxt(r.msg, j.msg || "");
  var pct = j.pct;
  if (j.meter && j.total > 0) pct = Math.min(100, (j.bytes / j.total) * 100);
  if (pct < 0) {
    if (!r.fill._ind) {
      r.fill._ind = 1;
      r.fill.classList.add("ind");
      r.fill.style.transform = "";
    }
    xfSetTxt(r.pct, "");
  } else {
    if (r.fill._ind) {
      r.fill._ind = 0;
      r.fill.classList.remove("ind");
    }
    r.fill.style.transform = "scaleX(" + (pct / 100).toFixed(4) + ")";
    xfSetTxt(r.pct, Math.round(pct) + "%");
  }
  if (j.plain != null && !j.meterOn) {
    r.sub.classList.add("plain");
    xfSetTxt(r.pl, j.plain);
    return;
  }
  r.sub.classList.remove("plain");
  var rem =
    j.total > j.bytes && j.esp > 512 ? (j.total - j.bytes) / j.esp : Infinity;
  if (isFinite(rem)) {
    var step = Math.max(0, (now - (j.etaAt || now)) / 1000);
    j.eta = isFinite(j.eta) ? Math.max(0, j.eta - step) * 0.9 + rem * 0.1 : rem;
    if (j.eta > rem * 3 + 5) j.eta = rem;
  }
  j.etaAt = now;
  xfSetTxt(r.a0, fs(j.bytes));
  xfSetTxt(r.a1, fs(j.total));
  xfSetTxt(r.b, fspeed(j.sp));
  var idle = now - j.lastMove > (j.kind === "up" ? 20000 : 8000);
  xfSetTxt(
    r.c,
    !idle && isFinite(j.eta) && isFinite(rem) ? xfEta(j.eta) : "ETA --",
  );
}

function xfTick() {
  var now = Date.now();
  _xf.jobs.forEach(function (j) {
    xfPaintJob(j, now);
  });
  if (now - _xf.lastWatch > 2000) {
    _xf.lastWatch = now;
    xfPump();
    _xf.jobs.slice().forEach(function (j) {
      if (
        j.kind === "up" &&
        j.state === "run" &&
        j.xhr &&
        !j.paused &&
        !j.probing &&
        !document.hidden &&
        now - Math.max(j.lastProg, _upLastVis) > 90000
      )
        upStall(j);
      if (j.kind === "up" && j.paused && !j.user && !j.rprobe) {
        j.rprobe = true;
        upProbe(function (ok) {
          j.rprobe = false;
          if (ok) upResume(j);
        });
      }
      if (j.kind === "up" && j.user && now - (j.keepAt || 0) > 20000) {
        j.keepAt = now;
        upKeep(j);
      }
    });
  }
}

var _rtLast = 0,
  _rtT = 0;
function refreshThrottled() {
  var wait = _rtLast + 1500 - Date.now();
  clearTimeout(_rtT);
  if (wait <= 0) {
    _rtLast = Date.now();
    softReload();
  } else
    _rtT = setTimeout(function () {
      _rtLast = Date.now();
      softReload();
    }, wait);
}

function startUpload(list, dir) {
  if (!list.length) return;
  if (dir == null) dir = cur;
  if (dir === cur && lockedBlock()) return;
  var have = {};
  if (dir === cur)
    all.forEach(function (e) {
      have[e.name.toLowerCase()] = 1;
    });
  _xf.jobs.forEach(function (o) {
    if (o.kind === "up" && o.dir === dir)
      Object.keys(o.tops).forEach(function (t) {
        have[t.toLowerCase()] = 1;
      });
  });
  var dup = {},
    keep = [];
  list.forEach(function (it) {
    var top = it.rel.split("/")[0];
    if (have[top.toLowerCase()]) dup[top] = 1;
    else keep.push(it);
  });
  var dn = Object.keys(dup);
  var busy = {},
    busyN = [];
  _xf.jobs.forEach(function (o) {
    if (o.kind === "up" && o.sigs)
      Object.keys(o.sigs).forEach(function (k) {
        busy[k] = 1;
      });
  });
  keep = keep.filter(function (it) {
    var f = it.file,
      k = it.rel.toLowerCase() + "|" + f.size + "|" + f.lastModified;
    if (busy[k]) {
      busyN.push(it.rel.split("/")[0]);
      return false;
    }
    busy[k] = 1;
    return true;
  });
  if (busyN.length) {
    var bu = busyN.filter(function (v, i) {
      return busyN.indexOf(v) === i;
    });
    toast(
      bu.length === 1
        ? '"' + bu[0] + '" is already uploading'
        : bu.length + " of these are already uploading",
      "warn",
      { icon: "bi-cloud-arrow-up" },
    );
  }
  if (dn.length) {
    toast(
      dn.length === 1
        ? '"' + dn[0] + '" already exists · rename it to upload'
        : dn.length + " names already exist · rename them to upload",
      "warn",
      { icon: "bi-exclamation-circle" },
    );
  }
  list = keep;
  if (!list.length) return;
  document.getElementById("upz").classList.remove("on");

  for (var hi = 0; hi < _xf.jobs.length; hi++) {
    var hj = _xf.jobs[hi];
    if (
      hj.kind === "up" &&
      hj.dir === dir &&
      hj.drive === drivePin &&
      hj.state === "queued" &&
      !hj.cancelled &&
      !hj.lost
    ) {
      upAppend(hj, list);
      return;
    }
  }

  var j = {
    kind: "up",
    dir: dir,
    drive: drivePin,
    list: list,
    idx: 0,
    ok: 0,
    fail: 0,
    paths: [],
    tops: {},
    total: 0,
    prev: 0,
    bytes: 0,
    sentBytes: 0,
    xhr: null,
    cancelled: false,
    lost: false,
    started: false,
    state: "queued",
    lastProg: Date.now(),
    nm: "",
    meter: true,
    plain: "Queued \u00b7 starts automatically",
    meterOn: false,
    pct: 0,
    where: xfPlace(dir),
    msg: "Queued · " + cnt(list.length, "file"),
  };
  j.pause = function (why, byUser) {
    upPause(j, why, byUser);
  };
  j.resume = function (byUser) {
    upResume(j, byUser);
  };
  j.sigs = {};
  for (var i = 0; i < list.length; i++) {
    j.total += list[i].file.size;
    j.tops[list[i].rel.split("/")[0]] = 1;
    j.sigs[
      list[i].rel.toLowerCase() +
        "|" +
        list[i].file.size +
        "|" +
        list[i].file.lastModified
    ] = 1;
  }
  j.cancel = function () {
    cancelUpload(j);
  };
  upUnits(j, list);
  xfAdd(j);
  xfPump();
}

function upLeaf(rel) {
  return rel.split("/").pop() || rel;
}
function upAppend(j, list) {
  for (var i = 0; i < list.length; i++) {
    var it = list[i];
    j.total += it.file.size;
    j.tops[it.rel.split("/")[0]] = 1;
    j.sigs[
      it.rel.toLowerCase() + "|" + it.file.size + "|" + it.file.lastModified
    ] = 1;
    j.list.push(it);
  }
  upUnits(j, list);
  if (j.state === "queued")
    j.msg = "Queued \u00b7 " + cnt(j.list.length - j.idx, "file");
  else
    j.msg =
      "(" +
      (j.idx + 1) +
      "/" +
      j.list.length +
      ") " +
      (j.nm || upLeaf(j.list[j.idx].rel));
  if (j.r) xfPaintJob(j, Date.now());
}

function upUnits(j, list) {
  j.units = j.units || {};
  list.forEach(function (it) {
    var top = it.rel.split("/")[0],
      u = j.units[top];
    if (!u)
      u = j.units[top] = {
        name: top,
        dir: it.rel.indexOf("/") > 0,
        n: 0,
        ok: 0,
        fail: 0,
        failed: [],
        why: "",
      };
    u.n++;
    it.top = top;
  });
}
function upUndoFor(paths) {
  return async function () {
    try {
      var r = await (
        await apiFetch(api("/api/delete_bulk"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ items: paths }),
        })
      ).json();
      toast(
        r.errors && r.errors.length
          ? "Upload undone, " + r.errors.length + " failed"
          : "Upload undone",
        r.errors && r.errors.length ? "er" : "ok",
        { icon: "bi-arrow-counterclockwise" },
      );
    } catch (e) {
      toast("Undo failed: " + e.message, "er");
    }
    reload();
  };
}
function upOkToast(j, msg, tp) {
  var now = Date.now();
  if (now - (j.winT || 0) > 6000) {
    j.winT = now;
    j.winN = 0;
  }
  if (++j.winN <= 5) {
    toast(msg, "ok", {
      icon: "bi-cloud-arrow-up",
      wrap: true,
      ms: 4500,
      undo: upUndoFor([tp]),
    });
    return;
  }
  j.qn = (j.qn || 0) + 1;
  j.qp = j.qp || [];
  j.qp.push(tp);
  clearTimeout(j.qt);
  j.qt = setTimeout(function () {
    upFlushQuiet(j);
  }, 2500);
}
function upFlushQuiet(j) {
  clearTimeout(j.qt);
  if (!j.qn) return;
  var n = j.qn,
    paths = j.qp;
  j.qn = 0;
  j.qp = [];
  toast(cnt(n, "more item") + ' uploaded to "' + xfLeaf(j.dir) + '"', "ok", {
    icon: "bi-cloud-arrow-up",
    wrap: true,
    ms: 4500,
    undo: upUndoFor(paths),
  });
}
function upNote(j, item, ok, why) {
  var u = j.units && j.units[item.top];
  if (!u) return;
  if (ok) u.ok++;
  else {
    u.fail++;
    if (u.failed.length < 3) u.failed.push(upLeaf(item.rel));
    if (!u.why) u.why = why || "";
  }
  if (u.ok + u.fail < u.n) return;
  var place = xfLeaf(j.dir),
    tp = j.dir ? j.dir + "/" + u.name : u.name;
  if (!u.fail) {
    upOkToast(
      j,
      u.dir
        ? 'Folder "' +
            u.name +
            '" uploaded to "' +
            place +
            '" \u00b7 ' +
            cnt(u.ok, "file")
        : '"' + u.name + '" uploaded to "' + place + '"',
      tp,
    );
  } else if (!u.dir) {
    toast(
      '"' +
        u.name +
        '" failed to upload to "' +
        place +
        '"' +
        (u.why ? " \u00b7 " + u.why : ""),
      "er",
      { icon: "bi-exclamation-triangle", wrap: true, ms: 6500 },
    );
  } else {
    var names =
      u.failed
        .map(function (n) {
          return '"' + n + '"';
        })
        .join(", ") +
      (u.fail > u.failed.length
        ? " +" + (u.fail - u.failed.length) + " more"
        : "");
    toast(
      'Folder "' +
        u.name +
        '" in "' +
        place +
        '": ' +
        (u.ok ? u.ok + " uploaded, " : "") +
        u.fail +
        " failed (" +
        names +
        ")" +
        (u.why ? " \u00b7 " + u.why : ""),
      "er",
      { icon: "bi-exclamation-triangle", wrap: true, ms: 6500 },
    );
  }
}

function xfPump() {
  var run = _xf.jobs.filter(function (o) {
    return o.kind === "up" && o.state === "run" && !o.user;
  }).length;
  for (var i = 0; i < _xf.jobs.length && run < XF_MAX_UP; i++) {
    var o = _xf.jobs[i];
    if (o.kind === "up" && o.state === "queued") {
      o.state = "run";
      o.meterOn = true;
      o.plain = null;
      o.lastProg = Date.now();
      o.lastMove = Date.now();
      o.samples = [];
      o.sp = 0;
      run++;
      uploadOne(o);
    }
  }
}

function upUid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}
function upProbe(cb) {
  var tries = 0;
  (function go() {
    var ctrl = new AbortController(),
      t = setTimeout(function () {
        ctrl.abort();
      }, 8000);
    fetch(api("/api/ping"), {
      cache: "no-store",
      signal: ctrl.signal,
      headers: { "X-Leo-Request": "1" },
    })
      .then(function (r) {
        clearTimeout(t);
        if (r.status === 401) {
          failAllTransfers("Session ended");
          handle401();
          cb(false);
          return;
        }
        if (r.ok)
          r.json()
            .then(leoNet)
            .catch(function () {});
        cb(true);
      })
      .catch(function () {
        clearTimeout(t);
        if (++tries < 3) setTimeout(go, 1500);
        else cb(false);
      });
  })();
}
function upMoving() {
  var n = Date.now();
  return _xf.jobs.some(function (j) {
    return (
      j.kind === "up" && j.state === "run" && j.xhr && n - j.lastProg < 6000
    );
  });
}
function upFileFailed(j, item, why) {
  if (j.state !== "run" || j.cancelled || j.lost || !item) return;
  if (j.started)
    cleanQueue({
      kind: "up",
      dir: j.dir,
      rel: item.rel,
      uid: item.uid,
      drive: j.drive,
    });
  j.prev += item.file.size;
  j.bytes = Math.max(j.bytes, j.prev);
  j.fail++;
  j.idx++;
  j.xhr = null;
  j.lastProg = Date.now();
  j.stalls = 0;
  j.chunking = false;
  j.retry = null;
  j.kick = null;
  upNote(j, item, false, why || "upload interrupted");
  uploadOne(j);
}
function upStall(j) {
  j.probing = true;
  upProbe(function (up) {
    j.probing = false;
    if (j.state !== "run" || j.lost || j.cancelled || j.paused) return;
    if (!up) {
      upPause(j, "the PC is not answering");
      return;
    }
    j.stalls = (j.stalls || 0) + 1;
    j.lastProg = Date.now();
    if (j.xhr && j.retry) {
      var x = j.xhr;
      j.xhr = null;
      try {
        x.abort();
      } catch (e) {}
      j.retry("upload stalled");
    }
  });
}

function upPause(j, why, byUser) {
  if (j.state !== "run" || j.cancelled || j.lost) return;
  if (byUser) j.user = true;
  if (j.paused) {
    if (byUser) upPaintPause(j);
    return;
  }
  j.paused = true;
  j.meterOn = false;
  upPaintPause(j);
  if (j.xhr) {
    var x = j.xhr;
    j.xhr = null;
    try {
      x.abort();
    } catch (e) {}
  }
  if (!byUser && !j.pauseToast) {
    j.pauseToast = true;
    toast(
      'Upload to "' +
        xfLeaf(j.dir) +
        '" paused \u00b7 it continues where it stopped when the connection is back',
      "warn",
      { icon: "bi-pause-circle", wrap: true, ms: 5000 },
    );
  }
  if (byUser) {
    upKeep(j, "pause");
    xfPump();
  }
}
function upPaintPause(j) {
  j.plain = j.user
    ? "Paused \u00b7 press play to continue"
    : "Paused \u00b7 " + "connection lost" + " \u00b7 continues automatically";
}
function upResume(j, byUser) {
  if (!j.paused || j.state !== "run" || j.cancelled || j.lost) return;
  if (j.user && !byUser) return;
  var was = j.user;
  j.user = false;
  j.paused = false;
  j.meterOn = true;
  j.plain = null;
  if (was) upKeep(j, "resume");
  j.lastProg = Date.now();
  j.lastMove = Date.now();
  j.samples = [];
  j.sp = 0;
  if (j.kick) j.kick();
}
function upResumeAll() {
  _xf.jobs.slice().forEach(function (j) {
    if (j.kind === "up") upResume(j);
    else if (j.paused && !j.user && j.resume) j.resume();
  });
}
function upConnLost(j) {
  upPause(j, "connection lost");
}
function upKeep(j, ev) {
  var it = j.list[j.idx];
  if (!it || !j.started || !it.uid) return;
  fetch(
    api(
      "/api/upkeep?path=" +
        encodeURIComponent(j.dir || "") +
        (ev ? "&ev=" + ev : ""),
      j.drive,
    ),
    {
      method: "POST",
      headers: {
        "X-Leo-Request": "1",
        "X-Filename": encodeURIComponent(it.rel),
        "X-Upload-Id": it.uid,
      },
    },
  ).catch(function () {});
}
function upLose(j, msg) {
  if (j.state === "end" || j.lost || j.cancelled) return;
  var item = j.list[j.idx];
  j.lost = true;
  j.lostMsg = msg;
  j.lostItem = item || null;
  if (j.xhr) {
    var x = j.xhr;
    j.xhr = null;
    try {
      x.abort();
    } catch (e) {}
  }
  j.retry = null;
  j.kick = null;
  j.paused = false;
  if (item && j.started)
    cleanQueue({
      kind: "up",
      dir: j.dir,
      rel: item.rel,
      uid: item.uid,
      drive: j.drive,
    });
  upFinish(j, "lost");
}

function cancelUpload(j) {
  if (j.state === "end" || j.lost) return;
  j.cancelled = true;
  var item = j.list[j.idx],
    wasRunning = !!j.xhr || !!j.chunking;
  if (j.xhr) {
    try {
      j.xhr.abort();
    } catch (e) {}
    j.xhr = null;
  }
  upFinish(j, "cancel", wasRunning ? item : null);
}

function upFinish(j, mode, item) {
  if (j.state === "end") return;
  j.state = "end";
  xfRemove(j);
  upFlushQuiet(j);
  var place = xfLeaf(j.dir),
    here = cur === j.dir;
  if (mode === "lost") {
    var li = j.lostItem,
      left = j.list.length - j.idx;
    toast(
      li
        ? (j.lostMsg || "Connection lost") +
            ' \u00b7 "' +
            upLeaf(li.rel) +
            '" could not be uploaded to "' +
            place +
            '"' +
            (left > 1
              ? " \u00b7 " + cnt(left - 1, "more file") + " not uploaded"
              : "")
        : (j.lostMsg || "Connection lost") +
            ' \u00b7 upload to "' +
            place +
            '" failed',
      "er",
      { icon: "bi-wifi-off", wrap: true, ms: 6500 },
    );
  } else if (mode === "cancel") {
    var finish = function (ok) {
      var first = item || j.list[j.idx],
        nm = first ? upLeaf(first.rel) : "",
        msg;
      if (item) {
        var rest = Math.max(0, j.list.length - j.idx - 1),
          u = j.units && j.units[item.top];
        msg =
          "Upload cancelled \u00b7 " +
          (u && u.dir
            ? 'folder "' +
              u.name +
              '" stopped at ' +
              u.ok +
              " of " +
              u.n +
              " files \u00b7 "
            : "") +
          (ok
            ? '"' + nm + '" was incomplete and removed'
            : 'could not remove the partial file "' + nm + '"');
        if (rest > 0)
          msg += " \u00b7 " + cnt(rest, "more file") + " not uploaded";
      } else if (nm) {
        var n = j.list.length - j.idx;
        msg =
          n > 1
            ? 'Upload cancelled \u00b7 "' +
              nm +
              '" and ' +
              cnt(n - 1, "more file") +
              " were not uploaded"
            : 'Upload cancelled \u00b7 "' + nm + '" was not uploaded';
      } else msg = "Upload cancelled";
      toast(msg, ok ? "warn" : "er", {
        icon: "bi-x-circle",
        wrap: true,
        ms: 5500,
      });
      if (cur === j.dir) refreshOnce();
    };
    if (item) {
      apiFetch(
        api("/api/upcancel?path=" + encodeURIComponent(j.dir || ""), j.drive),
        {
          method: "POST",
          headers: {
            "X-Filename": encodeURIComponent(item.rel),
            "X-Upload-Id": item.uid || "",
          },
        },
      )
        .then(function (r) {
          return r.json();
        })
        .then(function (d) {
          finish(!!(d && d.success && d.removed !== false));
        })
        .catch(function () {
          finish(false);
        });
    } else finish(true);
    xfPump();
    return;
  }
  if ((mode !== "lost" || j.ok) && here) refreshOnce();
  xfPump();
}

var _upQ = [],
  _upBusy = 0,
  UP_FLIGHT = 1;
function upTurn(j, go) {
  j.turnGo = go;
  if (_upQ.indexOf(j) < 0) _upQ.push(j);
  upPumpTurn();
}
function upPumpTurn() {
  while (_upBusy < UP_FLIGHT && _upQ.length) {
    var j = _upQ.shift(),
      go = j.turnGo;
    j.turnGo = null;
    if (!go || j.cancelled || j.lost || j.paused || j.state !== "run") continue;
    var tk = { d: false };
    j.tk = tk;
    _upBusy++;
    go(tk);
  }
}
function upTurnDone(tk) {
  if (!tk || tk.d) return;
  tk.d = true;
  _upBusy = Math.max(0, _upBusy - 1);
  upPumpTurn();
}
var _upLink = 0;
function upPartSize() {
  return _upLink
    ? Math.max(64 * 1024, Math.min(UP_CHUNK, Math.round(_upLink * 1.2)))
    : 512 * 1024;
}
var UP_CHUNK = 4 * 1024 * 1024,
  UP_PATIENCE = 10 * 60 * 1000,
  UP_HARD = 8;

function uploadOne(j) {
  if (j.cancelled || j.lost || j.state !== "run") return;
  if (j.idx >= j.list.length) {
    upFinish(j, "ok");
    return;
  }

  var item = j.list[j.idx];
  if (!item.uid) item.uid = upUid();
  var size = item.file.size,
    acked = 0,
    tries = 0,
    hard = 0,
    timer = 0,
    lastGood = Date.now();
  j.started = true;
  j.cur = 0;
  j.xhr = null;
  j.chunking = false;
  j.retry = null;
  j.kick = null;
  j.nm = item.rel.split("/").pop() || item.rel;
  j.msg = "(" + (j.idx + 1) + "/" + j.list.length + ") " + j.nm;

  function alive() {
    return (
      !j.cancelled && !j.lost && j.state === "run" && j.list[j.idx] === item
    );
  }

  function finish(good, why) {
    clearTimeout(timer);
    j.prev += size;
    j.bytes = Math.max(j.bytes, j.prev);
    j.chunking = false;
    j.retry = null;
    j.kick = null;
    if (good) {
      j.ok++;
      var top = item.rel.split("/")[0],
        tp = j.dir ? j.dir + "/" + top : top;
      if (j.paths.indexOf(tp) < 0) j.paths.push(tp);
      if (cur === j.dir && j.idx + 1 < j.list.length) refreshThrottled();
    } else j.fail++;
    upNote(j, item, good, why);
    j.idx++;
    j.xhr = null;
    j.lastProg = Date.now();
    j.stalls = 0;
    uploadOne(j);
  }

  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(function () {
      timer = 0;
      if (alive() && !j.paused && !j.xhr) chunk();
    }, ms);
  }

  function retry(why, isHard) {
    if (!alive()) return;
    j.xhr = null;
    if (j.paused) return;
    if (isHard && ++hard > UP_HARD) {
      upFileFailed(j, item, why || "upload interrupted");
      return;
    }
    if (Date.now() - lastGood > UP_PATIENCE) {
      upFileFailed(j, item, why || "upload interrupted");
      return;
    }
    tries++;
    j.lastProg = Date.now();
    schedule(
      Math.min(10000, Math.round(400 * Math.pow(1.6, Math.min(tries, 12)))),
    );
  }
  j.retry = retry;
  j.kick = function () {
    clearTimeout(timer);
    timer = 0;
    if (alive() && !j.paused && !j.xhr) {
      tries = 0;
      hard = 0;
      lastGood = Date.now();
      chunk();
    }
  };

  function chunk() {
    if (!alive() || j.paused) return;
    j.lastProg = Date.now();
    j.chunking = true;
    upTurn(j, send);
  }

  function send(tk) {
    if (!alive() || j.paused) {
      upTurnDone(tk);
      return;
    }
    var end = Math.min(size, acked + upPartSize()),
      xhr = new XMLHttpRequest(),
      dog = 0,
      t0 = Date.now();
    var sentBefore = j.sentBytes;
    j.xhr = xhr;
    j.chunking = true;
    xhr.addEventListener("loadend", function () {
      clearInterval(dog);
      upTurnDone(tk);
    });
    dog = setInterval(function () {
      if (j.xhr !== xhr) {
        clearInterval(dog);
        return;
      }
      if (Date.now() - j.lastProg > 25000 && navigator.onLine !== false) {
        clearInterval(dog);
        j.xhr = null;
        try {
          xhr.abort();
        } catch (e) {}
        retry("upload stalled");
      }
    }, 3000);

    xhr.upload.addEventListener("progress", function (e) {
      if (j.xhr !== xhr) return;
      j.sentBytes = sentBefore + e.loaded;
      j.cur = acked + e.loaded;
      var b = j.prev + j.cur;
      if (b > j.bytes) j.bytes = b;
      j.lastProg = Date.now();
      lastGood = j.lastProg;
      _lastOk = j.lastProg;
      j.stalls = 0;
    });

    xhr.addEventListener("load", function () {
      if (j.xhr !== xhr) return;
      var d = null;
      try {
        d = JSON.parse(xhr.responseText);
      } catch (e) {}
      if (xhr.status === 200) {
        if (!d || !d.success) {
          finish(false, (d && d.error) || "unreadable server reply");
          return;
        }
        tries = 0;
        hard = 0;
        j.xhr = null;
        lastGood = Date.now();
        j.pauseToast = false;
        var dtp = (Date.now() - t0) / 1000;
        j.sentBytes = sentBefore + (end - acked);
        if (dtp > 0.05 && end > acked) {
          var v = (end - acked) / dtp;
          _upLink = _upLink ? _upLink * 0.6 + v * 0.4 : v;
        }
        acked = typeof d.received === "number" ? d.received : end;
        j.cur = acked;
        j.bytes = Math.max(j.bytes, j.prev + acked);
        j.lastProg = Date.now();
        j.stalls = 0;
        if (d.complete || acked >= size) finish(true, "");
        else chunk();
        return;
      }
      if (xhr.status === 410) {
        acked = 0;
        j.cur = 0;
        retry("upload expired");
        return;
      }
      if (xhr.status === 409 && d && typeof d.received === "number") {
        acked = Math.min(d.received, size);
        retry("upload out of sync");
        return;
      }
      if (xhr.status === 502 || xhr.status === 503 || xhr.status === 504) {
        retry("server busy " + xhr.status);
        return;
      }
      if (xhr.status === 500) {
        retry("server error 500", true);
        return;
      }
      finish(false, (d && d.error) || "server error " + xhr.status);
    });

    xhr.addEventListener("error", function () {
      if (j.xhr !== xhr) return;
      j.xhr = null;
      if (j.cancelled || j.lost) return;
      upProbe(function (up) {
        if (!alive()) return;
        if (up) retry("upload interrupted");
        else upPause(j, "connection lost");
      });
    });
    xhr.addEventListener("abort", function () {
      if (j.xhr === xhr) j.xhr = null;
    });
    j.lastProg = Date.now();

    xhr.open(
      "POST",
      api("/api/upload?path=" + encodeURIComponent(j.dir), j.drive),
    );
    xhr.setRequestHeader("X-Filename", encodeURIComponent(item.rel));
    xhr.setRequestHeader("X-Upload-Id", item.uid);
    xhr.setRequestHeader("X-Upload-Offset", String(acked));
    xhr.setRequestHeader("X-Upload-Total", String(size));
    xhr.setRequestHeader("X-Leo-Request", "1");
    if (j.drive) xhr.setRequestHeader("X-Leo-Drive", j.drive);
    xhr.send(item.file.slice(acked, end));
  }
  if (j.paused) return;
  chunk();
}

function cancelZipDownload() {
  _xf.jobs
    .filter(function (j) {
      return j.kind === "zip";
    })
    .forEach(function (j) {
      j.cancel();
    });
}

var ZIP_KEY = "leo.zipjobs";
function zipSaved() {
  try {
    var a = JSON.parse(sessionStorage.getItem(ZIP_KEY) || "[]");
    return Array.isArray(a) ? a : [];
  } catch (e) {
    return [];
  }
}
function zipSaveAll(a) {
  try {
    sessionStorage.setItem(ZIP_KEY, JSON.stringify(a.slice(-10)));
  } catch (e) {}
}
function zipRemember(j) {
  var a = zipSaved().filter(function (o) {
    return o.id !== j.id2;
  });
  a.push({ id: j.id2, name: j.name, keys: j.keys, drive: j.drive });
  zipSaveAll(a);
}
function zipForget(id) {
  if (id)
    zipSaveAll(
      zipSaved().filter(function (o) {
        return o.id !== id;
      }),
    );
}

function zipJob(keys, name, label) {
  var j = {
    keys: keys || [],
    kind: "zip",
    state: "run",
    meter: true,
    meterOn: false,
    pct: -1,
    bytes: 0,
    total: 0,
    finished: false,
    id2: "",
    msg: label,
    plain: "Starting...",
    where: name,
    name: name,
    poll: 0,
    busy: false,
    lastOk: Date.now(),
    t0: 0,
    paused: false,
    drive: drivePin,
  };
  j.end = function (keep) {
    j.finished = true;
    if (j.poll) clearInterval(j.poll);
    j.poll = 0;
    if (!keep) zipForget(j.id2);
    xfRemove(j);
  };
  j.fail = function (lost, msg, type) {
    if (j.finished) return;
    j.end();
    toast(msg, type || "er", {
      icon: type === "warn" ? "bi-x-circle" : "bi-exclamation-triangle",
      wrap: true,
      ms: type === "warn" ? 4500 : 6500,
    });
    if (lost && j.id2) cleanQueue({ kind: "zip", id: j.id2 });
  };
  j.cancel = function () {
    if (j.finished) return;
    if (j.id2) {
      var id = j.id2;
      fetch(api("/api/dlcancel?id=" + id), {
        method: "POST",
        headers: { "X-Leo-Request": "1" },
      }).catch(function () {
        cleanQueue({ kind: "zip", id: id });
      });
    }
    j.cancelled = true;
    j.end();
    toast('Zipping cancelled · "' + j.name + '"', "warn", {
      icon: "bi-x-circle",
      wrap: true,
      ms: 4500,
    });
  };
  j.pause = function (why, byUser) {
    if (j.finished) return;
    if (byUser) {
      j.user = true;
      if (j.id2)
        fetch(api("/api/zippause?id=" + encodeURIComponent(j.id2) + "&on=1"), {
          method: "POST",
          headers: { "X-Leo-Request": "1" },
        }).catch(function () {});
    }
    if (j.paused && !byUser) return;
    j.paused = true;
    j.meterOn = false;
    j.plain = j.user
      ? "Paused \u00b7 press play to continue"
      : (why || "Connection lost") +
        " \u00b7 zipping goes on at the PC \u00b7 reconnecting...";
  };
  j.resume = function (byUser) {
    if (j.finished) return;
    if (j.user && !byUser) return;
    if (byUser) {
      j.user = false;
      j.paused = false;
      j.meterOn = false;
      j.plain = null;
      if (j.id2)
        fetch(api("/api/zippause?id=" + encodeURIComponent(j.id2) + "&on=0"), {
          method: "POST",
          headers: { "X-Leo-Request": "1" },
        }).catch(function () {});
    }
    if (j.tickNow) j.tickNow();
  };
  return j;
}

function zipTrack(j) {
  async function tick() {
    if (j.finished || j.busy) return;
    j.busy = true;
    try {
      var r = await fetch(api("/api/zipstatus?id=" + j.id2), {
        cache: "no-store",
        headers: { "X-Leo-Request": "1" },
      });
      if (r.status === 401) {
        handle401();
        j.busy = false;
        return;
      }
      var d = await r.json();
      j.lastOk = _lastOk = Date.now();
      if (j.finished) {
        j.busy = false;
        return;
      }
      j.paused = !!j.user;
      var st = d.state,
        name = j.name;
      if (st === "queued") {
        j.meterOn = false;
        j.pct = -1;
        j.msg = "Queued \u00b7 " + j.name;
        j.plain = j.user
          ? "Paused \u00b7 press play to continue"
          : "Starts when the PC has spare capacity" +
            (d.ahead ? " \u00b7 " + cnt(d.ahead, "job") + " ahead" : "");
      } else if (st === "scanning") {
        j.meterOn = false;
        j.pct = -1;
        j.msg = "Scanning files...";
        j.plain = d.files
          ? cnt(d.files, "file") + " · " + fs(d.bytes_total) + " found"
          : "Looking through the folders...";
      } else if (st === "zipping") {
        if (!j.meterOn) {
          j.meterOn = true;
          j.plain = null;
          j.samples = [];
          j.sp = 0;
          j.lastMove = Date.now();
        }
        j.bytes = Math.max(j.bytes, d.bytes_done);
        j.total = d.bytes_total;
        j.pct = 0;
        j.msg =
          (j.user ? "Paused · " : "Zipping · ") +
          d.files_done +
          "/" +
          d.files +
          (d.files === 1 ? " file" : " files");
        if (j.user) {
          j.meterOn = false;
          j.plain = "Paused \u00b7 press play to continue";
        }
      } else if (st === "ready") {
        j.end(true);
        clearSelection();
        if (d.skipped)
          toast(
            '"' +
              name +
              '" ready · ' +
              cnt(d.skipped, "file") +
              (d.skipped === 1
                ? " could not be read and was left out"
                : " could not be read and were left out"),
            "warn",
            { icon: "bi-file-earmark-zip", wrap: true, ms: 6000 },
          );
        else
          toast('"' + name + '" is ready · download started', "ok", {
            icon: "bi-file-earmark-zip",
            wrap: true,
            ms: 4500,
          });
        handOffDownload(api("/api/zipget?id=" + j.id2), name);
      } else if (st === "cancelled") {
        j.fail(false, 'Zipping cancelled · "' + name + '"', "warn");
      } else if (st === "failed") {
        j.fail(
          false,
          'Zip failed · "' + name + '" · ' + (d.error || "unknown error"),
          "er",
        );
      } else if (st === "unknown") {
        j.fail(false, '"' + name + '" expired · try again', "er");
      }
    } catch (e) {
      if (
        Date.now() - j.lastOk > 20000 &&
        !document.hidden &&
        navigator.onLine === false
      )
        j.pause("Connection lost");
    }
    j.busy = false;
  }
  j.tickNow = tick;
  j.poll = setInterval(tick, 350);
  tick();
}

async function _singleZipDownload(items, zipName) {
  var keys = items.map(function (it) {
    return typeof it === "string" ? it : JSON.stringify(it);
  });
  var dupZip = _xf.jobs.some(function (o) {
    return (
      o.kind === "zip" &&
      o.keys &&
      keys.every(function (k) {
        return o.keys.indexOf(k) >= 0;
      })
    );
  });
  if (dupZip) {
    toast(
      items.length === 1
        ? '"' + zipName + '" is already zipping'
        : "These items are already zipping",
      "warn",
      { icon: "bi-file-earmark-zip" },
    );
    return;
  }
  var j = zipJob(
    keys,
    zipName + ".zip",
    "Preparing " + cnt(items.length, "item") + "...",
  );
  xfAdd(j);

  try {
    var d = await (
      await apiFetch(api("/api/zipprep", j.drive), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: items, name: zipName }),
      })
    ).json();
    if (!d.id) throw new Error(d.error || "server error");
    j.id2 = d.id;
    j.name = d.name || j.name;
    if (j.cancelled) {
      fetch(api("/api/dlcancel?id=" + j.id2), {
        method: "POST",
        headers: { "X-Leo-Request": "1" },
      }).catch(function () {});
      return;
    }
  } catch (e) {
    if (!j.finished) {
      j.end();
      toast('Zip failed · "' + j.name + '" · ' + e.message, "er", {
        icon: "bi-exclamation-triangle",
        wrap: true,
        ms: 6500,
      });
    }
    return;
  }
  j.where = j.name;
  j.r.where.textContent = j.name;
  zipRemember(j);
  zipTrack(j);
}

async function zipRestore() {
  var saved = zipSaved();
  zipSaveAll([]);
  saved.forEach(function (o) {
    fetch(api("/api/dlcancel?id=" + encodeURIComponent(o.id), o.drive), {
      method: "POST",
      headers: { "X-Leo-Request": "1" },
    }).catch(function () {});
  });
}

function flagBad(inp, msg, box, after) {
  box = box || inp;
  after = after || box;
  box.classList.remove("shake");
  void box.offsetWidth;
  box.classList.add("bad", "shake");
  var h = after.parentNode.querySelector(
    '.field-hint[data-for="' + inp.id + '"]',
  );
  if (!h) {
    h = document.createElement("div");
    h.className = "field-hint";
    h.dataset.for = inp.id;
    after.insertAdjacentElement("afterend", h);
  }
  h.textContent = msg;
  void h.offsetWidth;
  h.classList.add("show");
  try {
    inp.focus();
  } catch (e) {}
  if (!inp._badOn) {
    inp._badOn = true;
    inp.addEventListener("input", function () {
      clearBad(inp, box, after);
    });
  }
}
function clearBad(inp, box, after) {
  box = box || inp;
  after = after || box;
  box.classList.remove("bad", "shake");
  var h =
    after.parentNode &&
    after.parentNode.querySelector('.field-hint[data-for="' + inp.id + '"]');
  if (h) h.classList.remove("show");
}
var _mkHist = false;
function showMk() {
  if (lockedBlock()) return;
  clearBad(document.getElementById("fn"));
  if (!_mkHist) {
    _mkHist = true;
    history.pushState(
      { path: cur, leoNav: true, navIndex: _navIndex, mk: 1 },
      "",
      location.href,
    );
  }
  document.getElementById("mkov").classList.add("show");
  setTimeout(function () {
    document.getElementById("fn").focus();
  }, 80);
}
function closeMk(fromPop) {
  var ov = document.getElementById("mkov"),
    fn = document.getElementById("fn");
  ov.classList.remove("show");
  clearBad(fn);
  setTimeout(function () {
    if (!ov.classList.contains("show")) fn.value = "";
  }, 320);
  if (_mkHist) {
    _mkHist = false;
    if (fromPop !== true) histBackFor("mk");
  }
}
async function mkDir() {
  var n = document.getElementById("fn").value.trim();
  if (!n) {
    flagBad(document.getElementById("fn"), "Enter a folder name");
    return;
  }
  var d = await (
    await apiFetch(
      api("/api/mkdir?path=" + encodeURIComponent(cur ? cur + "/" + n : n)),
      { method: "POST" },
    )
  ).json();
  closeMk();
  if (d.success) {
    toast("Folder created!", "ok");
    reload();
  } else toast(d.error || "Error", "er", { wrap: true, ms: 4000 });
}
function showRename(nm, cfp) {
  var rov = document.getElementById("rnov");
  if (cfp === undefined) delete rov.dataset.cfp;
  else rov.dataset.cfp = cfp;
  if (!_renameHist) {
    _renameHist = true;
    history.pushState(
      { path: cur, leoNav: true, navIndex: _navIndex, rename: 1 },
      "",
      location.href,
    );
  }
  clearBad(document.getElementById("rn-input"));
  document.getElementById("rn-input").value = nm;
  document.getElementById("rnov").classList.add("show");
  document.getElementById("rnov").dataset.orig = nm;
  setTimeout(function () {
    document.getElementById("rn-input").select();
  }, 80);
}
function closeRename(fromPop) {
  document.getElementById("rnov").classList.remove("show");
  clearBad(document.getElementById("rn-input"));
  if (_renameHist) {
    _renameHist = false;
    if (fromPop !== true) histBackFor("rename");
  }
}
async function doRename() {
  var orig = document.getElementById("rnov").dataset.orig,
    cfp = document.getElementById("rnov").dataset.cfp;
  var nw = document.getElementById("rn-input").value.trim();
  if (!nw) {
    flagBad(document.getElementById("rn-input"), "Name can't be empty");
    return;
  }
  if (nw === orig) {
    closeRename();
    return;
  }
  var p = cfp !== undefined ? cfp : cur ? cur + "/" + orig : orig;
  try {
    var d = await (
      await apiFetch(api("/api/rename?path=" + encodeURIComponent(p)), {
        method: "PATCH",
        headers: { "X-New-Name": encodeURIComponent(nw) },
      })
    ).json();
    closeRename();
    if (d.success) {
      toast("Renamed!", "ok");
      if (cfp !== undefined) {
        var par = folderParent(cfp);
        load((par ? par + "/" + nw : nw) + cur.slice(cfp.length));
      } else reload();
    } else
      toast(
        "Can\u2019t rename \u201c" +
          orig +
          "\u201d: " +
          (d.error || "Unknown error") +
          ".",
        "er",
        { ms: 4000, wrap: true },
      );
  } catch (e) {
    closeRename();
    toast(e.message, "er");
  }
}

var sortKey = "name",
  sortDir = "asc",
  viewMode = "grid";
try {
  sortKey = localStorage.getItem("leo_sort") || "name";
  sortDir = localStorage.getItem("leo_sortdir") || "asc";
  viewMode = localStorage.getItem("leo_view") || "grid";
} catch (e) {}
var SORTS = [
  ["name", "Name", "bi-sort-alpha-down"],
  ["date", "Date modified", "bi-calendar3"],
  ["size", "Size", "bi-hdd"],
  ["type", "Type", "bi-file-earmark"],
];

function sortedView(items) {
  var q = (document.getElementById("sqi").value || "").toLowerCase();
  var f = q
    ? items.filter(function (i) {
        return i.name.toLowerCase().includes(q);
      })
    : items.slice();
  if (_pendDel.size)
    f = f.filter(function (i) {
      return !_pendDel.has(cur ? cur + "/" + i.name : i.name);
    });
  var dir = sortDir === "desc" ? -1 : 1;
  f.sort(function (a, b) {
    if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
    var r = 0;
    if (!a.is_dir) {
      if (sortKey === "date") r = (a.modified || 0) - (b.modified || 0);
      else if (sortKey === "size") r = (a.size || 0) - (b.size || 0);
      else if (sortKey === "type") r = ext(a.name).localeCompare(ext(b.name));
    }
    var byName = a.name.localeCompare(b.name, undefined, {
      numeric: true,
      sensitivity: "base",
    });
    if (!r) return byName * (a.is_dir && sortKey !== "name" ? 1 : dir);
    return r * dir;
  });
  return f;
}
function fdate(sec) {
  if (!sec) return "";
  var d = new Date(sec * 1000);
  return (
    " · " +
    d.toLocaleDateString(undefined, {
      day: "2-digit",
      month: "short",
      year: "numeric",
    })
  );
}
function setSort(k) {
  if (k === sortKey) sortDir = sortDir === "asc" ? "desc" : "asc";
  else {
    sortKey = k;
    sortDir = k === "date" || k === "size" ? "desc" : "asc";
  }
  try {
    localStorage.setItem("leo_sort", sortKey);
    localStorage.setItem("leo_sortdir", sortDir);
  } catch (e) {}
  closeSortMenu();
  applyViewPrefs();
  render(all);
}
function sortBtnKeep(on) {
  var b = document.getElementById("sort-btn");
  if (b) b.classList.toggle("keep", on);
}
function closeSortMenu() {
  var m = document.getElementById("smenu");
  if (m) m.classList.remove("show");
  sortBtnKeep(false);
}
function toggleSortMenu(e) {
  e.stopPropagation();
  var m = document.getElementById("smenu");
  if (!m) {
    m = document.createElement("div");
    m.id = "smenu";
    m.className = "smenu";
    document.body.appendChild(m);
  }
  if (m.classList.contains("show")) {
    m.classList.remove("show");
    sortBtnKeep(false);
    return;
  }
  m.innerHTML =
    '<div class="smenu-h">Sort by</div>' +
    SORTS.map(function (s) {
      var on = sortKey === s[0];
      return (
        '<div class="ci' +
        (on ? " on" : "") +
        '" onclick="setSort(\'' +
        s[0] +
        '\')"><i class="bi ' +
        s[2] +
        '"></i> ' +
        s[1] +
        (on
          ? '<i class="bi ' +
            (sortDir === "asc" ? "bi-arrow-up" : "bi-arrow-down") +
            ' dir"></i>'
          : "") +
        "</div>"
      );
    }).join("");
  var r = document.getElementById("sort-btn").getBoundingClientRect();
  m.style.top = r.bottom + 6 + "px";
  m.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 200)) + "px";
  m.classList.add("show");
  sortBtnKeep(true);
}
function toggleViewMode() {
  viewMode = viewMode === "grid" ? "list" : "grid";
  try {
    localStorage.setItem("leo_view", viewMode);
  } catch (e) {}
  applyViewPrefs();
  render(all);
}
function applyViewPrefs() {
  var v = document.getElementById("view-btn"),
    s = document.getElementById("sort-btn");
  if (v) {
    v.innerHTML =
      '<i class="bi ' +
      (viewMode === "grid" ? "bi-list-ul" : "bi-grid-3x3-gap-fill") +
      '"></i>';
    v.title = viewMode === "grid" ? "List view" : "Grid view";
  }
  if (s)
    s.innerHTML =
      '<i class="bi ' +
      (sortDir === "asc" ? "bi-sort-down-alt" : "bi-sort-up") +
      '"></i>';
}
document.addEventListener("click", closeSortMenu);
applyViewPrefs();

function toastIcon(msg, type) {
  var m = (msg || "").toLowerCase();
  if (/streaming in another app/.test(m)) return "bi-cast";
  if (/being downloaded/.test(m)) return "bi-download";
  if (/being zipped/.test(m)) return "bi-file-earmark-zip";
  if (/being viewed in leo/.test(m)) return "bi-eye";
  if (/open on (this|the host) pc|program window|host pc (is|seems)/.test(m))
    return "bi-window";
  if (/lost|offline/.test(m)) return "bi-wifi-off";
  if (/cancel/.test(m)) return "bi-x-circle";
  if (/restor|undone/.test(m)) return "bi-arrow-counterclockwise";
  if (/delet|remov|discard/.test(m) && type !== "er") return "bi-trash3";
  if (/upload/.test(m)) return "bi-cloud-arrow-up";
  if (/download|browser/.test(m)) return "bi-download";
  if (/zip/.test(m)) return "bi-file-earmark-zip";
  return type === "er" ? "bi-exclamation-triangle" : "bi-check-circle";
}
function tcSync() {
  var c = document.getElementById("tc"),
    open = document.getElementById("viewer").classList.contains("show");
  if (open) c.classList.add("top");
  else if (!c.children.length) c.classList.remove("top");
  try {
    bnPlace();
  } catch (e) {}
}
function topLayer(c) {
  try {
    if (!c.showPopover) return;
    if (c.matches(":popover-open")) c.hidePopover();
    c.showPopover();
  } catch (e) {}
}
function tcHome() {
  var c = document.getElementById("tc");
  if (!c) return;
  var f = vwFsEl(),
    host = document.body;
  if (
    f &&
    f.nodeType === 1 &&
    !/^(VIDEO|IMG|CANVAS|IFRAME|AUDIO)$/.test(f.tagName)
  )
    host = f;
  if (c.parentNode !== host) host.appendChild(c);
}
function tcFsChange() {
  tcHome();
  tcSync();
  var c = document.getElementById("tc");
  if (c && c.children.length) topLayer(c);
}
document.addEventListener("fullscreenchange", tcFsChange);
document.addEventListener("webkitfullscreenchange", tcFsChange);
window.addEventListener(
  "pointerdown",
  function (e) {
    var t = e.target && e.target.closest && e.target.closest(".toast");
    if (t && t._down) t._down(e);
  },
  true,
);
function toast(msg, type, opts) {
  opts = opts || {};
  var c = document.getElementById("tc"),
    t = document.createElement("div");
  if (!opts.undo) {
    var dup = [].some.call(c.children, function (x) {
      var s = x.querySelector("span");
      return (
        s &&
        !x._leaving &&
        (s.textContent === String(msg) || x._raw === String(msg))
      );
    });
    if (dup) return;
  }
  tcHome();
  tcSync();
  var oneLine =
    !opts.card &&
    (!!opts.undo || /^(Restored|Upload undone|Undo failed)/i.test(String(msg)));
  t.className =
    "toast " +
    (type || "ok") +
    (opts.undo ? " has-undo" : "") +
    (opts.card ? " card" : "") +
    (!oneLine ? " wrap" : "") +
    (oneLine ? " one-line" : "");
  var wm = /\[\[wait=(\d+)\]\]/.exec(String(msg));
  var ms = opts.ms || (opts.undo ? UNDO_TOAST_MS : TOAST_MS);
  if (wm) ms = Math.max(ms, Math.min(65000, wm[1] * 1000 + 1500));
  t.style.setProperty("--ms", ms + "ms");
  t.innerHTML =
    (opts.card
      ? '<i class="bi ico ' +
        (opts.icon || toastIcon(msg, type)) +
        '"></i><div class="lp-pop-t"><b></b><span></span></div>'
      : '<i class="bi ' +
        (opts.icon || toastIcon(msg, type)) +
        '"></i><span></span>') +
    (opts.undo
      ? '<button class="toast-undo" type="button">' +
        esc(opts.undoLabel || "Undo") +
        '</button><div class="toast-bar"></div>'
      : "");
  t.querySelector("span").textContent = msg;
  t._raw = String(msg);
  if (wm) {
    var endAt = Date.now() + wm[1] * 1000,
      sp = t.querySelector("span"),
      liveIv = 0;
    var liveTick = function () {
      if (!t.isConnected && liveIv) {
        clearInterval(liveIv);
        return;
      }
      var left = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
      sp.textContent = t._raw.replace(wm[0], left ? left + " sec" : "a moment");
      if (!left) clearInterval(liveIv);
    };
    liveTick();
    liveIv = setInterval(liveTick, 250);
  }
  if (opts.card) t.querySelector("b").textContent = opts.card;
  var gone = false,
    timer = 0,
    remain = ms,
    t0 = 0;
  var undoLive = !!opts.undo,
    undoTimer = 0;
  topLayer(c);

  function arm(n) {
    clearTimeout(timer);
    remain = n;
    t0 = Date.now();
    timer = setTimeout(close, n);
  }
  function pause() {
    if (gone || undoLive) return;
    clearTimeout(timer);
    remain = Math.max(0, remain - (Date.now() - t0));
  }
  function resume() {
    if (gone || undoLive) return;
    arm(Math.max(remain, 1200));
  }
  function expireUndo() {
    if (gone || !undoLive) return;
    undoLive = false;
    var b = t.querySelector(".toast-undo");
    if (b) {
      b.disabled = true;
      b.tabIndex = -1;
      b.setAttribute("aria-hidden", "true");
      b.style.width = b.offsetWidth + "px";
      void b.offsetWidth;
      b.classList.add("out");
      t.classList.add("undo-done");
    }
    remain = 0;
    if (pid === null && !hovered) arm(700);
  }

  function leave(dir) {
    if (t._leaving) return;
    t._leaving = true;
    gone = true;
    clearTimeout(timer);
    clearTimeout(undoTimer);
    stopTrack();
    noAnim();
    t.classList.remove("dragging", "held");
    t.classList.add("leaving");
    var h = t.offsetHeight,
      w = t.offsetWidth || 300,
      top = c.classList.contains("top");
    t.style.height = h + "px";
    void t.offsetHeight;
    t.style.transition =
      "transform .32s var(--tr), opacity .24s ease, scale .2s var(--tr), height .3s .1s var(--tr), min-height .3s .1s var(--tr), margin-top .3s .1s var(--tr)";
    t.style.transform = dir
      ? "translateX(" + dir * w * 1.15 + "px)"
      : "translateY(" + (top ? -10 : 10) + "px) scale(.97)";
    t.style.opacity = "0";
    t.style.height = "0px";
    t.style.minHeight = "0px";
    t.style.marginTop = "-6px";
    setTimeout(function () {
      t.remove();
      tcSync();
    }, 440);
  }
  t._leave = leave;
  function noAnim() {
    t.style.animation = "none";
  }
  t.addEventListener("animationend", function (e) {
    if (e.target === t) noAnim();
  });
  function close() {
    leave(0);
  }
  if (opts.undo)
    t.querySelector(".toast-undo").onclick = function () {
      if (gone || !undoLive) return;
      leave(0);
      opts.undo();
    };
  c.appendChild(t);
  var live = [].filter.call(c.children, function (x) {
    return !x.classList.contains("leaving");
  });
  while (live.length > 3) {
    var o = live.shift();
    if (o._leave) o._leave(0);
    else o.remove();
  }
  if (opts.undo) undoTimer = setTimeout(expireUndo, ms);
  else arm(ms);

  [
    "click",
    "dblclick",
    "touchstart",
    "touchmove",
    "touchend",
    "wheel",
    "contextmenu",
  ].forEach(function (ev) {
    t.addEventListener(
      ev,
      function (e) {
        e.stopPropagation();
        if (ev === "contextmenu") e.preventDefault();
      },
      { passive: false },
    );
  });

  var sx = 0,
    sy = 0,
    dx = 0,
    st0 = 0,
    pid = null,
    drag = false,
    hovered = false;
  function onMove(e) {
    if (pid === null || e.pointerId !== pid || gone) return;
    var mx = e.clientX - sx,
      my = e.clientY - sy;
    if (!drag) {
      if (Math.abs(mx) < 6) return;
      if (Math.abs(my) > Math.abs(mx) * 1.6 && Math.abs(my) > 12) return;
      drag = true;
      t.style.transition = "";
      t.classList.add("dragging");
      try {
        t.setPointerCapture(pid);
      } catch (er) {}
    }
    dx = mx;
    if (e.cancelable) e.preventDefault();
    t.style.transform = "translateX(" + dx + "px)";
    t.style.opacity = String(
      Math.max(0.2, 1 - Math.abs(dx) / ((t.offsetWidth || 300) * 1.1)),
    );
  }
  function stopTrack() {
    pid = null;
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", endDrag, true);
    window.removeEventListener("pointercancel", endDrag, true);
  }
  function endDrag(e) {
    if (pid === null || (e && e.pointerId !== pid)) return;
    var was = drag,
      id = pid;
    stopTrack();
    try {
      t.releasePointerCapture(id);
    } catch (er) {}
    drag = false;
    if (gone) return;
    t.classList.remove("held");
    var w = t.offsetWidth || 300,
      v = Math.abs(dx) / Math.max(1, Date.now() - st0);
    if (
      was &&
      e &&
      e.type !== "pointercancel" &&
      (Math.abs(dx) > w * 0.35 || (v > 0.6 && Math.abs(dx) > 30))
    ) {
      leave(dx < 0 ? -1 : 1);
      return;
    }
    if (was) {
      t.classList.remove("dragging");
      t.style.transition =
        "transform .34s var(--tr), opacity .3s ease, scale .2s var(--tr)";
      t.style.transform = "";
      t.style.opacity = "";
      setTimeout(function () {
        if (!t._leaving) t.style.transition = "";
      }, 320);
    }
    if (!hovered) resume();
  }
  t._down = function (e) {
    if (
      gone ||
      pid !== null ||
      (e.pointerType === "mouse" && e.button !== 0) ||
      (e.target.closest && e.target.closest(".toast-undo"))
    )
      return;
    pid = e.pointerId;
    sx = e.clientX;
    sy = e.clientY;
    dx = 0;
    drag = false;
    st0 = Date.now();
    pause();
    noAnim();
    t.classList.add("held");
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", endDrag, true);
    window.addEventListener("pointercancel", endDrag, true);
  };
  t.addEventListener("pointerenter", function (e) {
    if (e.pointerType === "mouse" && !gone) {
      hovered = true;
      pause();
    }
  });
  t.addEventListener("pointerleave", function (e) {
    if (e.pointerType === "mouse" && !gone) {
      hovered = false;
      if (pid === null) resume();
    }
  });
  return t;
}

init();

(function () {
  var SEL =
    "button, a, label, [onclick], .item, .crumb, .drive-item, .drive-chip-btn, .move-item, .ci, .upz-btn, .upz-close";
  var cur = null,
    tm = 0;
  function clear() {
    if (cur) {
      cur.classList.remove("tap");
      cur = null;
    }
  }
  var keepEl = null;
  document.addEventListener(
    "pointerdown",
    function (e) {
      var k = e.target.closest && e.target.closest("[data-keep]");
      if (keepEl && keepEl !== k) {
        keepEl.classList.remove("keep");
        keepEl = null;
      }
      if (k) {
        k.classList.add("keep");
        keepEl = k;
      }
      if (e.pointerType === "mouse") return;
      var el = e.target.closest && e.target.closest(SEL);
      clearTimeout(tm);
      clear();
      if (!el || el.matches(".pv-bar button")) return;
      cur = el;
      el.classList.add("tap");
    },
    true,
  );
  function release(e) {
    if (!cur) return;
    var el = cur;
    clearTimeout(tm);
    tm = setTimeout(
      function () {
        el.classList.remove("tap");
        if (cur === el) cur = null;
      },
      e.type === "pointercancel" ? 0 : 160,
    );
  }
  document.addEventListener("pointerup", release, true);
  document.addEventListener("pointercancel", release, true);
})();

var _prop = null;
function propDate(sec) {
  try {
    return new Date(sec * 1000).toLocaleString(undefined, {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch (e) {
    return new Date(sec * 1000).toString();
  }
}
function propBytes(n) {
  return (n || 0).toLocaleString() + " byte" + (n === 1 ? "" : "s");
}
function propSizeHtml(n) {
  return esc(fs(n)) + "<small>(" + propBytes(n) + ")</small>";
}
function propRow(k, v, id) {
  return (
    '<div class="prop-row"><div class="prop-k">' +
    k +
    '</div><div class="prop-v"' +
    (id ? ' id="' + id + '"' : "") +
    ">" +
    v +
    "</div></div>"
  );
}
function propAttr(label, n, total) {
  var st = n === 0 ? "" : n === total ? "on" : "mix";
  var ic =
    n === 0
      ? "bi-square"
      : n === total
        ? "bi-check-square-fill"
        : "bi-dash-square-fill";
  return (
    '<span class="prop-attr ' +
    st +
    '"><i class="bi ' +
    ic +
    '"></i>' +
    label +
    "</span>"
  );
}

function propHz(hz) {
  if (!hz) return "—";
  return (
    esc(String(+(hz / 1000).toFixed(3)) + " kHz") +
    "<small>(" +
    hz.toLocaleString() +
    " Hz)</small>"
  );
}
function propDur(sec) {
  var ds = Math.round(sec),
    h = Math.floor(ds / 3600),
    m = Math.floor((ds % 3600) / 60),
    x = ds % 60;
  return (
    (h ? h + ":" + (m < 10 ? "0" : "") + m : m) + ":" + (x < 10 ? "0" : "") + x
  );
}
function propAudio(a) {
  var s =
    '<div class="prop-subh"><i class="bi bi-music-note-beamed"></i> Audio details</div>';
  if (a.container) s += propRow("Format", esc(a.container));
  s += propRow(
    "Codec",
    esc(a.codec_name || a.codec) +
      (a.profile
        ? ' <span class="pp-note">(' + esc(a.profile) + ")</span>"
        : ""),
  );
  var cc =
    a.compression === "Lossless"
      ? "ok"
      : a.compression === "Lossy"
        ? "warn"
        : "blue";
  s += propRow(
    "Compression",
    '<span class="pp-chip ' + cc + '">' + esc(a.compression) + "</span>",
  );
  s += propRow("Sample rate", propHz(a.rate));
  if (a.bits)
    s += propRow(
      "Bit depth",
      a.bits === 1
        ? "1-bit (DSD)"
        : a.bits + "-bit" + (a.float ? " float" : ""),
    );
  else if (a.compression === "Lossy")
    s += propRow("Bit depth", "—<small>not used by lossy formats</small>");
  if (a.channels || a.layout)
    s += propRow(
      "Channels",
      esc(a.layout || "") +
        (a.channels &&
        a.layout &&
        a.layout.indexOf(String(a.channels)) < 0 &&
        !/^(Mono|Stereo)/.test(a.layout)
          ? "<small>" + a.channels + " channels</small>"
          : ""),
    );
  if (a.bitrate)
    s += propRow(
      "Bitrate",
      Math.round(a.bitrate / 1000).toLocaleString() + " kb/s",
    );
  if (a.duration) s += propRow("Duration", propDur(a.duration));
  return s;
}

async function showProps(paths) {
  paths = paths || [...selected];
  if (!paths.length) {
    toast("Nothing selected", "er");
    return;
  }
  var ov = document.getElementById("propov"),
    head = document.getElementById("prop-head"),
    body = document.getElementById("prop-body");
  closePropsJob();
  var my = (_prop = { seq: (_prop ? _prop.seq : 0) + 1, job: null, timer: 0 })
    .seq;
  propHistPush();
  var rt = setTimeout(function () {
    if (!_prop || _prop.seq !== my || ov.classList.contains("show")) return;
    head.innerHTML =
      '<div class="prop-head-ico"><i class="bi bi-hourglass-split" style="font-size:24px;color:var(--mut)"></i></div><div class="prop-head-txt"><div class="prop-head-name">Reading details...</div></div>';
    body.innerHTML = "";
    propHistPush();
    ov.classList.add("show");
  }, 200);
  try {
    var r = await apiFetch(api("/api/props"), {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: paths }),
    });
    var d = await r.json();
    clearTimeout(rt);
    if (!_prop || _prop.seq !== my) {
      if (d.job)
        apiFetch(api("/api/propscancel"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ job: d.job }),
        }).catch(function () {});
      return;
    }
    if (d.error) throw new Error(d.error);
    _prop.job = d.job;
    var wasOpen = ov.classList.contains("show");
    paintProps(d, wasOpen);
    propHistPush();
    ov.classList.add("show");
    if (!d.done) pollProps(my);
  } catch (e) {
    clearTimeout(rt);
    if (_prop && _prop.seq === my) {
      closeProps();
    }
    toast("Properties: " + (e.message || "failed"), "er");
  }
}

var _propLast = null;
function paintProps(d, fade) {
  _propLast = d;
  var items = d.items,
    n = items.length,
    multi = n > 1,
    it = items[0];
  var head = document.getElementById("prop-head"),
    body = document.getElementById("prop-body");
  var dirs = items.filter(function (x) {
      return x.is_dir;
    }).length,
    files = n - dirs;

  if (multi) {
    head.innerHTML =
      '<div class="prop-head-ico"><i class="bi bi-files" style="font-size:28px;color:var(--acc)"></i></div>' +
      '<div class="prop-head-txt"><div class="prop-head-name">' +
      n +
      " items</div>" +
      '<div class="prop-head-sub">' +
      (files ? files + " file" + (files > 1 ? "s" : "") : "") +
      (files && dirs ? ", " : "") +
      (dirs ? dirs + " folder" + (dirs > 1 ? "s" : "") : "") +
      " selected</div></div>";
  } else {
    head.innerHTML =
      '<div class="prop-head-ico">' +
      fileIcon(it.name, it.is_dir, "font-size:30px") +
      "</div>" +
      '<div class="prop-head-txt"><div class="prop-head-name">' +
      esc(it.name) +
      "</div></div>";
  }

  var h = "";
  var types = {},
    locs = {};
  items.forEach(function (x) {
    types[x.type] = 1;
    locs[x.location] = 1;
  });
  var tk = Object.keys(types),
    lk = Object.keys(locs);
  var typeTxt = !multi
    ? esc(it.type) +
      (it.ext ? ' <span class="pp-note">(.' + esc(it.ext) + ")</span>" : "")
    : tk.length === 1
      ? "All of type " + esc(tk[0])
      : "Multiple types";
  var locTxt =
    !multi || lk.length === 1
      ? (multi ? "All in " : "") + esc(lk[0])
      : "Multiple locations";
  h +=
    '<div class="prop-sec">' +
    propRow("Type", typeTxt) +
    (!multi && it.mime ? propRow("MIME", esc(it.mime)) : "") +
    propRow("Location", locTxt) +
    "</div>";

  h +=
    '<div class="prop-sec">' +
    propRow("Size", "", "pp-size") +
    propRow("Size on disk", "", "pp-disk") +
    (it.is_dir || multi ? propRow("Contains", "", "pp-cont") : "") +
    "</div>";

  if (!multi) {
    h +=
      '<div class="prop-sec">' +
      propRow("Created", esc(propDate(it.created))) +
      propRow("Modified", esc(propDate(it.modified))) +
      propRow("Accessed", esc(propDate(it.accessed))) +
      "</div>";
  }

  if (!multi && (it.dims || it.tags || it.video)) {
    var dt = "";
    if (it.dims)
      dt += propRow("Dimensions", it.dims[0] + " × " + it.dims[1] + " px");
    if (it.video) {
      var vv = it.video;
      if (vv.width)
        dt += propRow("Resolution", vv.width + " × " + vv.height + " px");
      if (vv.duration) {
        var ds = Math.round(vv.duration),
          dh = Math.floor(ds / 3600),
          dm = Math.floor((ds % 3600) / 60),
          dsec = ds % 60;
        dt += propRow(
          "Duration",
          (dh ? dh + ":" + (dm < 10 ? "0" : "") + dm : dm) +
            ":" +
            (dsec < 10 ? "0" : "") +
            dsec,
        );
      }
      var fmtBr = function (b) {
        return b >= 1000000
          ? (b / 1000000).toFixed(1) + " Mb/s"
          : Math.round(b / 1000) + " kb/s";
      };
      if (vv.bitrate_video)
        dt += propRow("Video bitrate", fmtBr(vv.bitrate_video));
      if (vv.bitrate_total)
        dt += propRow("Total bitrate", fmtBr(vv.bitrate_total));
      if (vv.fps)
        dt += propRow("Frame rate", Math.round(vv.fps * 100) / 100 + " fps");
      if (vv.codec) dt += propRow("Video codec", esc(vv.codec));
    }
    if (it.tags) {
      if (it.tags.title) dt += propRow("Title", esc(it.tags.title));
      if (it.tags.artist) dt += propRow("Artist", esc(it.tags.artist));
      if (it.tags.album) dt += propRow("Album", esc(it.tags.album));
      if (it.tags.year) dt += propRow("Year", esc(it.tags.year));
    }
    h += '<div class="prop-sec">' + dt + "</div>";
  }

  var flow = "";
  if (!multi && window.propExtraFor) {
    try {
      flow = window.propExtraFor(it) || "";
    } catch (e) {}
  }
  if (flow) h += flow;
  else if (!multi && it.audio && _ffOk)
    h += '<div class="prop-sec prop-tech">' + propAudio(it.audio) + "</div>";

  var ro = items.filter(function (x) {
      return x.readonly;
    }).length,
    hid = items.filter(function (x) {
      return x.hidden;
    }).length,
    sy = items.filter(function (x) {
      return x.system;
    }).length;
  h +=
    '<div class="prop-sec">' +
    propRow(
      "Attributes",
      '<div class="prop-attrs">' +
        propAttr("Read-only", ro, n) +
        propAttr("Hidden", hid, n) +
        (sy ? propAttr("System", sy, n) : "") +
        "</div>",
    ) +
    "</div>";

  body.innerHTML = h;
  body.scrollTop = 0;
  var SP =
    '<svg class="pp-spin" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.12 10.61 A8 8 0 0 1 17.14 5.87 M16.06 1.81 L17.14 5.87 L12.96 5.51 M19.88 13.39 A8 8 0 0 1 6.86 18.13 M7.94 22.19 L6.86 18.13 L11.04 18.49"/></svg>';
  var c1 = document.getElementById("pp-size"),
    c2 = document.getElementById("pp-disk"),
    c3 = document.getElementById("pp-cont");
  if (c1)
    c1.innerHTML =
      '<span class="pp-n"></span>' + SP + '<small class="pp-b"></small>';
  if (c2)
    c2.innerHTML =
      '<span class="pp-n"></span>' + SP + '<small class="pp-b"></small>';
  if (c3)
    c3.innerHTML =
      '<span class="pp-f"></span>, <span class="pp-d"></span>' +
      SP +
      '<small class="pp-sk"></small>';
  if (fade) {
    [head, body].forEach(function (el) {
      el.classList.remove("in");
      void el.offsetWidth;
      el.classList.add("in");
    });
  }
  updateProps(d, true);
}

function refreshPropFlow() {
  var ov = document.getElementById("propov");
  if (
    !ov ||
    !ov.classList.contains("show") ||
    !_propLast ||
    !_propLast.items ||
    _propLast.items.length !== 1
  )
    return;
  if (!window.propExtraFor && !document.querySelector("#prop-body .prop-flow"))
    return;
  var cur = document.querySelector("#prop-body .prop-flow"),
    html = "";
  try {
    html = window.propExtraFor(_propLast.items[0]) || "";
  } catch (e) {}
  if (!!cur !== !!html) {
    paintProps(_propLast, false);
    return;
  }
  if (!cur || !html) return;
  var t = document.createElement("div");
  t.innerHTML = html;
  var nu = t.firstElementChild;
  if (nu && nu.outerHTML !== cur.outerHTML) cur.replaceWith(nu);
}

function ppAnim(el, to, set, instant) {
  if (el._raf) {
    cancelAnimationFrame(el._raf);
    el._raf = 0;
  }
  var from = el._v || 0;
  var reduce =
    window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (instant || reduce || from === to) {
    el._v = to;
    set(to);
    return;
  }
  var t0 = performance.now(),
    dur = 340;
  (function step(now) {
    var p = Math.min(1, (now - t0) / dur),
      e = 1 - Math.pow(1 - p, 3),
      v = from + (to - from) * e;
    el._v = p < 1 ? v : to;
    set(p < 1 ? Math.round(v) : to);
    if (p < 1) el._raf = requestAnimationFrame(step);
    else el._raf = 0;
  })(t0);
}

function updateProps(d, first) {
  var sz = document.getElementById("pp-size"),
    dk = document.getElementById("pp-disk"),
    ct2 = document.getElementById("pp-cont");
  if (!sz) return;
  var inst = !!(first && d.done);
  [sz, dk, ct2].forEach(function (c) {
    if (c) c.classList.toggle("busy", !d.done);
  });
  [
    [sz, d.total],
    [dk, d.disk],
  ].forEach(function (a) {
    var cell = a[0],
      n = cell.querySelector(".pp-n"),
      b = cell.querySelector(".pp-b");
    ppAnim(
      n,
      a[1],
      function (v) {
        n.textContent = fs(v);
        b.textContent = "(" + propBytes(v) + ")";
      },
      inst,
    );
  });
  if (ct2) {
    var f = ct2.querySelector(".pp-f"),
      fo = ct2.querySelector(".pp-d"),
      sk = ct2.querySelector(".pp-sk");
    ppAnim(
      f,
      d.files,
      function (v) {
        f.textContent = v.toLocaleString() + " File" + (v === 1 ? "" : "s");
      },
      inst,
    );
    ppAnim(
      fo,
      d.folders,
      function (v) {
        fo.textContent = v.toLocaleString() + " Folder" + (v === 1 ? "" : "s");
      },
      inst,
    );
    sk.textContent =
      d.skipped && d.done
        ? d.skipped +
          " item" +
          (d.skipped > 1 ? "s" : "") +
          " could not be read"
        : "";
  }
}

function pollProps(my) {
  if (!_prop || _prop.seq !== my) return;
  _prop.timer = setTimeout(async function () {
    if (!_prop || _prop.seq !== my) return;
    try {
      var d = await (
        await apiFetch(
          api("/api/propsstatus?job=" + encodeURIComponent(_prop.job)),
          { cache: "no-store" },
        )
      ).json();
      if (!_prop || _prop.seq !== my) return;
      if (d.error) {
        return;
      }
      updateProps(d);
      if (!d.done) pollProps(my);
    } catch (e) {
      if (_prop && _prop.seq === my) pollProps(my);
    }
  }, 350);
}

function closePropsJob() {
  if (!_prop) return;
  clearTimeout(_prop.timer);
  if (_prop.job)
    apiFetch(api("/api/propscancel"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ job: _prop.job }),
    }).catch(function () {});
  _prop.seq++;
  _prop.job = null;
}
var _propHist = false;
function propHistPush() {
  if (!_propHist) {
    _propHist = true;
    history.pushState(
      { path: cur, leoNav: true, navIndex: _navIndex, props: 1 },
      "",
      location.href,
    );
  }
}
function closeProps(fromPop) {
  closePropsJob();
  var ov = document.getElementById("propov");
  ov.classList.remove("show");
  if (_propHist) {
    _propHist = false;
    if (fromPop !== true) histBackFor("props");
  }
}
document.addEventListener("keydown", function (e) {
  if (e.key !== "Escape") return;
  var on = function (id) {
    return document.getElementById(id).classList.contains("show");
  };
  if (on("moveov")) closeMoveModal();
  else if (on("rnov")) closeRename();
  else if (on("mkov")) closeMk();
  else if (on("propov")) closeProps();
});
