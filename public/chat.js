// Live updates for the chat room. Written in plain ES3/ES5 with
// XMLHttpRequest so it runs in older Kindle browsers. Without JS the page
// still works: the form posts normally and the page refreshes every 30s.
(function () {
  var list = document.getElementById("messages");
  var scrollArea = document.getElementById("chat-scroll");
  var form = document.getElementById("send");
  var input = document.getElementById("body");
  var status = document.getElementById("status");
  var onlineCount = document.getElementById("online-count");
  if (!list || !form || !input || !window.XMLHttpRequest) return;

  var latest = parseInt(list.getAttribute("data-latest"), 10) || 0;
  var polling = false;
  var sending = false;
  var POLL_MS = 4000;
  var ERRORS = {
    "empty": "Type a message first.",
    "too-long": "Messages can be up to 500 characters.",
    "slow-down": "Wait a few seconds between messages.",
    "unauthorized": "You were logged out. Refresh to log in again."
  };

  function setStatus(text) {
    if (status) status.innerHTML = text;
  }

  function isAtBottom() {
    if (scrollArea && scrollArea.scrollHeight > scrollArea.clientHeight) {
      return scrollArea.scrollHeight - scrollArea.scrollTop - scrollArea.clientHeight <= 48;
    }
    var pageTop = document.documentElement.scrollTop || document.body.scrollTop;
    var pageHeight = document.documentElement.scrollHeight || document.body.scrollHeight;
    var viewportHeight = window.innerHeight || document.documentElement.clientHeight;
    return pageTop + viewportHeight >= pageHeight - 48;
  }

  function scrollToBottom() {
    if (scrollArea && scrollArea.scrollHeight > scrollArea.clientHeight) {
      scrollArea.scrollTop = scrollArea.scrollHeight;
    } else {
      window.scrollTo(0, document.documentElement.scrollHeight || document.body.scrollHeight);
    }
  }

  function enhanceMessages() {
    var rows = list.getElementsByTagName("li");
    for (var i = 0; i < rows.length; i++) {
      var li = rows[i];
      if (li.className && li.className.indexOf("empty") !== -1) continue;

      var whoEl = li.querySelector ? li.querySelector(".who") : null;
      if (whoEl && !whoEl.getElementsByTagName("a").length) {
        var name = (whoEl.textContent || "").replace(/:$/, "").replace(/^\s+|\s+$/g, "");
        if (name) {
          whoEl.innerHTML = '<a href="/u/' + encodeURIComponent(name) + '">' + whoEl.innerHTML + '</a>';
        }
      }

      if (li.className.indexOf("has-reply") === -1) {
        li.className = (li.className ? li.className + " " : "") + "has-reply";
        var authorName = whoEl ? (whoEl.textContent || "").replace(/:$/, "").replace(/^\s+|\s+$/g, "") : "";
        var bodyEl = (li.querySelector && li.querySelector(".body, p, div:last-child")) || li;
        var rawText = (bodyEl.textContent || "").replace(/^\s+|\s+$/g, "");
        if (authorName && rawText.indexOf(authorName) === 0) {
          rawText = rawText.slice(authorName.length).replace(/^[:\s]+/, "");
        }
        var snippet = rawText.slice(0, 45) + (rawText.length > 45 ? "..." : "");

        if (authorName) {
          var btn = document.createElement("button");
          btn.type = "button";
          btn.className = "link reply-btn";
          btn.style.marginLeft = "8px";
          btn.style.fontSize = "0.85em";
          btn.textContent = "Reply";
          btn.setAttribute("data-reply-to", authorName);
          btn.setAttribute("data-reply-snip", snippet);
          li.appendChild(btn);
        }
      }
    }
  }

  list.onclick = function (e) {
    e = e || window.event;
    var targetEl = e.target || e.srcElement;
    while (targetEl && targetEl !== list) {
      if (targetEl.className && targetEl.className.indexOf("reply-btn") !== -1) {
        var toUser = targetEl.getAttribute("data-reply-to") || "";
        var snip = targetEl.getAttribute("data-reply-snip") || "";
        input.value = "@" + toUser + ' ("' + snip + '") -> ';
        scrollToBottom();
        input.focus();
        if (input.setSelectionRange) {
          input.setSelectionRange(input.value.length, input.value.length);
        }
        return false;
      }
      targetEl = targetEl.parentNode;
    }
  };

  function request(method, url, body, done) {
    var xhr = new XMLHttpRequest();
    xhr.open(method, url, true);
    xhr.setRequestHeader("Accept", "application/json");
    if (body) xhr.setRequestHeader("Content-Type", "application/x-www-form-urlencoded");
    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return;
      var data = null;
      try { data = JSON.parse(xhr.responseText); } catch (e) {}
      done(xhr.status, data);
    };
    xhr.send(body || null);
  }

  function poll() {
    if (polling) return;
    polling = true;
    request("GET", "/api/messages?after=" + latest + "&t=" + new Date().getTime(), null, function (code, data) {
      polling = false;
      if (code === 401) { setStatus(ERRORS.unauthorized); return; }
      if (code !== 200 || !data) { setStatus("Connection lost. Retrying..."); return; }
      if (data.html) {
        var followLatest = isAtBottom();
        var empty = document.getElementById("empty");
        if (empty) empty.parentNode.removeChild(empty);
        list.innerHTML = list.innerHTML + data.html;
        enhanceMessages();
        latest = data.latest;
        if (followLatest) scrollToBottom();
      }
      setStatus("Live · new messages at the bottom");
    });
  }

  function updateOnlineCount() {
    if (!onlineCount) return;
    request("POST", "/api/online", null, function (code, data) {
      if (code === 200 && data && typeof data.online === "number") {
        onlineCount.innerHTML = String(data.online);
      } else {
        onlineCount.innerHTML = "unavailable";
      }
    });
  }

  form.onsubmit = function () {
    var text = input.value.replace(/^\s+|\s+$/g, "");
    if (!text || sending) return false;
    sending = true;
    request("POST", "/api/messages", "body=" + encodeURIComponent(text), function (code, data) {
      sending = false;
      if (code === 201) {
        input.value = "";
        poll();
      } else {
        setStatus((data && ERRORS[data.error]) || "Could not send. Try again.");
      }
    });
    return false;
  };

  enhanceMessages();
  setStatus("Live · new messages at the bottom");
  scrollToBottom();
  updateOnlineCount();
  setInterval(poll, POLL_MS);
  setInterval(updateOnlineCount, 30000);
})();

