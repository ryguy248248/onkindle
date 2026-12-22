(function () {
  var editor = document.getElementById("pixel-editor");
  if (!editor) return;

  var input = document.getElementById("pixel-data");
  var cells = document.getElementById("pixel-grid").getElementsByTagName("button");
  var colors = document.getElementById("pixel-palette").getElementsByTagName("button");
  var undo = document.getElementById("pixel-undo");
  var width = 16;
  var pixels = input.value.split("");
  var blank = new Array(width * width + 1).join("0");
  var shade = 3;
  var active = 0;
  var history = [];
  var painting = false;

  function paint(index, color) {
    pixels[index] = String(color);
    cells[index].className = "pixel shade-" + color;
    cells[index].setAttribute("aria-label", "Row " + (Math.floor(index / width) + 1) +
      ", column " + (index % width + 1) + ": " + colors[color].textContent);
  }

  function update() {
    input.value = pixels.join("");
    undo.disabled = history.length === 0;
  }

  function remember() {
    history.push(input.value);
    if (history.length > 64) history.shift();
  }

  function restore(drawing) {
    for (var index = 0; index < cells.length; index++) {
      if (pixels[index] !== drawing.charAt(index)) paint(index, drawing.charAt(index));
    }
    update();
  }

  function selectCell(index) {
    cells[active].tabIndex = -1;
    cells[index].tabIndex = 0;
    active = index;
  }

  function paintCell(index) {
    selectCell(index);
    if (pixels[index] === String(shade)) return;
    remember();
    paint(index, shade);
    update();
  }

  function bindCell(index) {
    cells[index].onfocus = function () { selectCell(index); };
    cells[index].onmousedown = function (event) {
      if (event.button !== 0) return;
      painting = true;
      paintCell(index);
    };
    cells[index].onmouseenter = function () {
      if (painting) paintCell(index);
    };
    cells[index].onclick = function () { paintCell(index); };
    cells[index].onkeydown = function (event) {
      event = event || window.event;
      var next = index;
      switch (event.keyCode) {
        case 37: if (index % width > 0) next--; break;
        case 38: if (index >= width) next -= width; break;
        case 39: if (index % width < width - 1) next++; break;
        case 40: if (index < cells.length - width) next += width; break;
        case 13:
        case 32:
          if (event.preventDefault) event.preventDefault();
          paintCell(index);
          return false;
        default: return;
      }
      cells[next].focus();
      return false;
    };
  }

  document.onmouseup = function () { painting = false; };


  /* Touch support for e-reader screens: drag a finger across cells to draw. */
  var grid = document.getElementById("pixel-grid");

  function cellAtPoint(x, y) {
    var target = document.elementFromPoint ? document.elementFromPoint(x, y) : null;
    while (target && target !== grid) {
      for (var i = 0; i < cells.length; i++) {
        if (cells[i] === target) return i;
      }
      target = target.parentNode;
    }
    return -1;
  }

  grid.ontouchstart = function (event) {
    if (!event.touches || !event.touches.length) return;
    var touch = event.touches[0];
    var index = cellAtPoint(touch.clientX, touch.clientY);
    if (index < 0) return;
    painting = true;
    paintCell(index);
    if (event.preventDefault) event.preventDefault();
  };

  grid.ontouchmove = function (event) {
    if (!painting || !event.touches || !event.touches.length) return;
    var touch = event.touches[0];
    var index = cellAtPoint(touch.clientX, touch.clientY);
    if (index >= 0) paintCell(index);
    if (event.preventDefault) event.preventDefault();
  };

  grid.ontouchend = function () { painting = false; };
  grid.ontouchcancel = function () { painting = false; };

  function bindColor(index) {
    colors[index].onclick = function () {
      colors[shade].setAttribute("aria-pressed", "false");
      shade = index;
      colors[shade].setAttribute("aria-pressed", "true");
    };
  }

  for (var cell = 0; cell < cells.length; cell++) bindCell(cell);
  for (var color = 0; color < colors.length; color++) bindColor(color);

  undo.onclick = function () {
    if (history.length) restore(history.pop());
    if (undo.disabled) cells[active].focus();
  };
  document.getElementById("pixel-clear").onclick = function () {
    if (input.value === blank) return;
    remember();
    restore(blank);
  };
  editor.removeAttribute("hidden");
})();
