const SAVE_KEY = "eink_life_save_v1";

const firstNames = ["Arthur", "Clara", "Julian", "Mabel", "Eleanor", "Silas", "Nora", "Jasper"];
const lastNames = ["Pendelton", "Vance", "Mercer", "Thorne", "Sterling", "Blackwood", "Hayes"];

const randomEvents = [
  { minAge: 1, maxAge: 5, text: "You learned how to stack wooden blocks without knocking them over.", happy: 5, smarts: 4 },
  { minAge: 6, maxAge: 12, text: "You won second place in the local spelling bee.", happy: 8, smarts: 6 },
  { minAge: 6, maxAge: 17, text: "You caught a nasty seasonal cold and stayed in bed reading.", health: -8, smarts: 3 },
  { minAge: 13, maxAge: 19, text: "You stayed up all night debating philosophy with friends.", happy: 6, smarts: 5, health: -3 },
  { minAge: 18, maxAge: 65, text: "You found a crisp $50 bill tucked inside a used bookstore novel.", bank: 50, happy: 5 },
  { minAge: 20, maxAge: 70, text: "A neighbor complimented your sense of style.", looks: 4, happy: 5 },
  { minAge: 25, maxAge: 80, text: "You pulled a muscle while carrying groceries.", health: -6, happy: -4 }
];

const dilemmas = [
  {
    minAge: 8, maxAge: 16,
    prompt: "A classmate asks to copy your homework before class. What do you do?",
    options: [
      { label: "Let them copy it", result: "You helped them out, though the teacher looked suspicious.", happy: 4, smarts: -2 },
      { label: "Refuse and offer to tutor them", result: "They were annoyed at first, but you both aced the quiz.", smarts: 6, happy: 2 }
    ]
  },
  {
    minAge: 18, maxAge: 55,
    prompt: "A friend pitches a risky local coffee cart investment for $500.",
    options: [
      { label: "Invest $500", result: "The cart did surprisingly well! You doubled your money.", bank: 500, happy: 10 },
      { label: "Politely decline", result: "You kept your savings safe in the bank.", smarts: 3 }
    ]
  },
  {
    minAge: 22, maxAge: 60,
    prompt: "Your boss asks you to work through the weekend for a modest bonus.",
    options: [
      { label: "Work the weekend", result: "You earned $300, though you feel exhausted.", bank: 300, health: -6, happy: -5 },
      { label: "Take the weekend off", result: "You rested up and enjoyed a quiet walk in the park.", health: 5, happy: 7 }
    ]
  }
];

let state = {};

function clamp(val) {
  return Math.max(0, Math.min(100, val));
}

function saveGame() {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(state));
  } catch (e) {}
}

function loadGame() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.age !== "number" || !Array.isArray(parsed.logs)) return false;

    state = parsed;
    const log = document.getElementById("log");
    log.innerHTML = "";
    state.logs.forEach(function(item) {
      const entry = document.createElement("div");
      entry.className = "log-entry";
      entry.innerHTML = '<span class="log-age">Age ' + item.age + ':</span> ' + item.text;
      log.appendChild(entry);
    });
    log.scrollTop = log.scrollHeight;

    document.getElementById("choice-box").style.display = "none";
    document.getElementById("main-controls").style.display = "grid";
    updateUI();
    return true;
  } catch (e) {
    return false;
  }
}

function resetGame() {
  const fName = firstNames[Math.floor(Math.random() * firstNames.length)];
  const lName = lastNames[Math.floor(Math.random() * lastNames.length)];
  state = {
    name: fName + " " + lName,
    age: 0,
    bank: 0,
    happy: 70 + Math.floor(Math.random() * 25),
    health: 75 + Math.floor(Math.random() * 25),
    smarts: 40 + Math.floor(Math.random() * 50),
    looks: 40 + Math.floor(Math.random() * 50),
    alive: true,
    logs: []
  };
  document.getElementById("log").innerHTML = "";
  document.getElementById("choice-box").style.display = "none";
  document.getElementById("main-controls").style.display = "grid";
  addLog("You were born as " + state.name + ".");
  updateUI();
  saveGame();
}

function addLog(text) {
  state.logs.push({ age: state.age, text: text });
  if (state.logs.length > 100) state.logs.shift();

  const log = document.getElementById("log");
  const entry = document.createElement("div");
  entry.className = "log-entry";
  entry.innerHTML = '<span class="log-age">Age ' + state.age + ':</span> ' + text;
  log.appendChild(entry);
  log.scrollTop = log.scrollHeight;
}

function updateUI() {
  document.getElementById("char-name").textContent = state.name;
  let stage = "Infant";
  if (state.age >= 5) stage = "Child";
  if (state.age >= 13) stage = "Teenager";
  if (state.age >= 18) stage = "Adult";
  if (state.age >= 65) stage = "Senior";
  if (!state.alive) stage = "Deceased";

  document.getElementById("char-meta").textContent = "Age " + state.age + " \u2022 " + stage;
  document.getElementById("bank-display").textContent = "$" + state.bank.toLocaleString();

  ["happy", "health", "smarts", "looks"].forEach(function(stat) {
    document.getElementById("val-" + stat).textContent = state[stat];
    document.getElementById("bar-" + stat).style.width = state[stat] + "%";
  });
}

function ageUp() {
  if (!state.alive) return;
  state.age++;

  if (state.age > 50) state.health = clamp(state.health - Math.floor(Math.random() * 4));
  if (state.age >= 18) state.bank += Math.floor(state.smarts * 15);

  if (state.health <= 0 || (state.age > 75 && Math.random() < (state.age - 70) * 0.04)) {
    state.alive = false;
    state.health = 0;
    addLog("You passed away peacefully at age " + state.age + " with $" + state.bank.toLocaleString() + " to your name.");
    updateUI();
    saveGame();
    return;
  }

  const validDilemmas = dilemmas.filter(function(d) { return state.age >= d.minAge && state.age <= d.maxAge; });
  if (validDilemmas.length > 0 && Math.random() < 0.35) {
    triggerDilemma(validDilemmas[Math.floor(Math.random() * validDilemmas.length)]);
    updateUI();
    saveGame();
    return;
  }

  const validEvents = randomEvents.filter(function(e) { return state.age >= e.minAge && state.age <= e.maxAge; });
  if (validEvents.length > 0) {
    const ev = validEvents[Math.floor(Math.random() * validEvents.length)];
    applyEffects(ev);
    addLog(ev.text);
  } else {
    addLog("Another quiet year passed by.");
  }

  updateUI();
  saveGame();
}

function triggerDilemma(dilemma) {
  const box = document.getElementById("choice-box");
  const prompt = document.getElementById("choice-prompt");
  const btnContainer = document.getElementById("choice-buttons");

  document.getElementById("main-controls").style.display = "none";
  box.style.display = "block";
  prompt.textContent = dilemma.prompt;
  btnContainer.innerHTML = "";

  dilemma.options.forEach(function(opt) {
    const btn = document.createElement("button");
    btn.className = "choice-btn";
    btn.textContent = "\u25B8 " + opt.label;
    btn.onclick = function() {
      applyEffects(opt);
      addLog(opt.result);
      box.style.display = "none";
      document.getElementById("main-controls").style.display = "grid";
      updateUI();
      saveGame();
    };
    btnContainer.appendChild(btn);
  });
}

function doActivity(type) {
  if (!state.alive) return;
  if (type === "study") {
    state.smarts = clamp(state.smarts + 3);
    state.happy = clamp(state.happy - 1);
    addLog("You spent the afternoon reading at the library. (+Smarts)");
  } else if (type === "exercise") {
    state.health = clamp(state.health + 3);
    state.looks = clamp(state.looks + 2);
    addLog("You went for a long brisk walk. (+Health, +Looks)");
  } else if (type === "work") {
    if (state.age < 14) {
      addLog("You are too young to take on odd jobs.");
    } else {
      const pay = 25 + Math.floor(Math.random() * 50);
      state.bank += pay;
      state.happy = clamp(state.happy - 2);
      addLog("You picked up a quick odd job and earned $" + pay + ".");
    }
  }
  updateUI();
  saveGame();
}

function applyEffects(obj) {
  if (obj.happy) state.happy = clamp(state.happy + obj.happy);
  if (obj.health) state.health = clamp(state.health + obj.health);
  if (obj.smarts) state.smarts = clamp(state.smarts + obj.smarts);
  if (obj.looks) state.looks = clamp(state.looks + obj.looks);
  if (obj.bank) state.bank += obj.bank;
}

document.getElementById("btn-age").addEventListener("click", ageUp);
document.getElementById("btn-study").addEventListener("click", function() { doActivity("study"); });
document.getElementById("btn-exercise").addEventListener("click", function() { doActivity("exercise"); });
document.getElementById("btn-work").addEventListener("click", function() { doActivity("work"); });
document.getElementById("btn-reset").addEventListener("click", resetGame);

if (!loadGame()) {
  resetGame();
}
