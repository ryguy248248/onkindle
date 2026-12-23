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
  var typingStatus = document.getElementById("global-typing");
  if (!list || !form || !input || !window.XMLHttpRequest) return;

  var latest = parseInt(list.getAttribute("data-latest"), 10) || 0;
  var polling = false;
  var sending = false;
  var POLL_MS = 4000;
  var ERRORS = {
    "empty": "Type a message first.",
    "too-long": "Messages can be up to 500 characters.",
    "not-editable": "You can only edit your own recent messages.",
    "slow-down": "Wait a few seconds between messages.",
    "unauthorized": "You were logged out. Refresh to log in again."
  };

  function findByClass(root, className) {
    var nodes = root.getElementsByTagName("*");
    var wanted = " " + className + " ";
    for (var i = 0; i < nodes.length; i++) {
      var classes = " " + (nodes[i].className || "") + " ";
      if (classes.indexOf(wanted) !== -1) return nodes[i];
    }
    return null;
  }

  function readText(node) {
    if (typeof node.textContent === "string") return node.textContent;
    if (typeof node.innerText === "string") return node.innerText;
    var value = "";
    for (var i = 0; i < node.childNodes.length; i++) {
      var child = node.childNodes[i];
      if (child.nodeType === 3 || child.nodeType === 4) value += child.nodeValue;
      else value += readText(child);
    }
    return value;
  }

  function writeText(node, value) {
    if (typeof node.textContent === "string") node.textContent = value;
    else if (typeof node.innerText === "string") node.innerText = value;
    else {
      while (node.firstChild) node.removeChild(node.firstChild);
      node.appendChild(document.createTextNode(value));
    }
  }

  function setStatus(text) {
    if (status) writeText(status, text);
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

      var whoEl = findByClass(li, "who");
      if (whoEl && !whoEl.getElementsByTagName("a").length) {
        var name = readText(whoEl).replace(/:$/, "").replace(/^\s+|\s+$/g, "");
        if (name) {
          whoEl.innerHTML = '<a href="/u/' + encodeURIComponent(name) + '">' + whoEl.innerHTML + '</a>';
        }
      }

      if (li.className.indexOf("has-reply") === -1) {
        li.className = (li.className ? li.className + " " : "") + "has-reply";
        var authorName = whoEl ? readText(whoEl).replace(/:$/, "").replace(/^\s+|\s+$/g, "") : "";
        var bodyEl = findByClass(li, "body") || li.getElementsByTagName("p")[0] || li;
        var rawText = readText(bodyEl).replace(/^\s+|\s+$/g, "");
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
          writeText(btn, "Reply");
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
      if (targetEl.className && targetEl.className.indexOf("edit-message-btn") !== -1) {
        var item = targetEl.parentNode;
        var bodyNode = findByClass(item, "text");
        if (!bodyNode || findByClass(item, "edit-message-form")) return false;
        var editor = document.createElement("form");
        editor.className = "edit-message-form";
        var field = document.createElement("textarea");
        field.maxLength = 500;
        field.value = readText(bodyNode);
        var save = document.createElement("button");
        save.type = "submit";
        writeText(save, "Save");
        var cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "link";
        writeText(cancel, "Cancel");
        editor.appendChild(field); editor.appendChild(save); editor.appendChild(cancel); item.appendChild(editor);
        bodyNode.style.display = "none";
        cancel.onclick = function () { item.removeChild(editor); bodyNode.style.display = ""; };
        editor.onsubmit = function () {
          request("POST", "/api/messages/edit", "id=" + encodeURIComponent(item.getAttribute("data-id")) + "&body=" + encodeURIComponent(field.value), function (code, data) {
            if (code === 200 && data && data.ok) {
              if (editor.parentNode) editor.parentNode.removeChild(editor);
              bodyNode.style.display = "";
              poll();
            } else {
              setStatus((data && ERRORS[data.error]) || "Could not edit that message.");
            }
          });
          return false;
        };
        field.focus(); return false;
      }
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
    request("GET", "/api/messages?after=0&t=" + new Date().getTime(), null, function (code, data) {
      polling = false;
      if (code === 401) { setStatus(ERRORS.unauthorized); return; }
      if (code !== 200 || !data) { setStatus("Connection lost. Retrying..."); return; }
      if (data.html) {
        // Do not replace the message list while an inline editor is open.
        if (findByClass(list, "edit-message-form")) return;
        var followLatest = isAtBottom();
        var empty = document.getElementById("empty");
        if (empty) empty.parentNode.removeChild(empty);
        list.innerHTML = data.html;
        enhanceMessages();
        latest = data.latest;
        if (followLatest) scrollToBottom();
      }
      setStatus("Live · new messages at the bottom");
    });
  }

  var lastTypingSent = 0;
  function sendTyping() {
    if (!input.value.replace(/^\s+|\s+$/g, "")) return;
    if (new Date().getTime() - lastTypingSent < 1800) return;
    lastTypingSent = new Date().getTime();
    request("POST", "/api/typing", "typing=1", function () {});
  }

  function updateTypingStatus() {
    request("GET", "/api/typing?t=" + new Date().getTime(), null, function (code, data) {
      if (code !== 200 || !data || !typingStatus) return;
      var names = data.typing || [];
      writeText(typingStatus, names.length ? names.join(", ") + (names.length === 1 ? " is typing…" : " are typing…") : "");
    });
  }

  function updateOnlineCount() {
    if (!onlineCount) return;
    request("POST", "/api/online", null, function (code, data) {
      if (code === 200 && data && typeof data.online === "number") {
        writeText(onlineCount, String(data.online));
      } else {
        writeText(onlineCount, "unavailable");
      }
    });
  }

  input.onkeyup = sendTyping;
  input.onchange = sendTyping;
  input.oninput = sendTyping;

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
  updateTypingStatus();
  setInterval(poll, POLL_MS);
  setInterval(updateOnlineCount, 30000);
  setInterval(updateTypingStatus, POLL_MS);
})();

