var SAVE_KEY = "eink_life_save_v1";
var LEADERBOARD_KEY = "eink_life_dates_leaderboard_v1";

var firstNames = ["Arthur", "Clara", "Julian", "Mabel", "Eleanor", "Silas", "Nora", "Jasper"];
var lastNames = ["Pendelton", "Vance", "Mercer", "Thorne", "Sterling", "Blackwood", "Hayes"];

var randomEvents = [
  { minAge: 1, maxAge: 5, text: "You learned how to stack wooden blocks without knocking them over.", happy: 5, smarts: 4 },
  { minAge: 6, maxAge: 12, text: "You won second place in the local spelling bee.", happy: 8, smarts: 6 },
  { minAge: 6, maxAge: 17, text: "You caught a nasty seasonal cold and stayed in bed reading.", health: -8, smarts: 3 },
  { minAge: 13, maxAge: 19, text: "You stayed up all night debating philosophy with friends.", happy: 6, smarts: 5, health: -3 },
  { minAge: 18, maxAge: 65, text: "You found a crisp $50 bill tucked inside a used bookstore novel.", bank: 50, happy: 5 },
  { minAge: 20, maxAge: 70, text: "A neighbor complimented your sense of style.", looks: 4, happy: 5 },
  { minAge: 25, maxAge: 80, text: "You pulled a muscle while carrying groceries.", health: -6, happy: -4 }
];

var dilemmas = [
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

var state = {};

function setText(element, value) {
  if (!element) return;
  if (typeof element.textContent === "string") element.textContent = value;
  else if (typeof element.innerText === "string") element.innerText = value;
  else {
    while (element.firstChild) element.removeChild(element.firstChild);
    element.appendChild(document.createTextNode(String(value)));
  }
}

function isArray(value) {
  return Object.prototype.toString.call(value) === "[object Array]";
}

function formatMoney(value) {
  var amount = String(Math.floor(Number(value) || 0));
  return amount.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function appendLogEntry(log, age, message) {
  var entry = document.createElement("div");
  var label = document.createElement("span");
  entry.className = "log-entry";
  label.className = "log-age";
  label.appendChild(document.createTextNode("Age " + age + ":"));
  entry.appendChild(label);
  entry.appendChild(document.createTextNode(" " + message));
  log.appendChild(entry);
}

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
    var raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return false;
    var parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.age !== "number" || !isArray(parsed.logs)) return false;

    state = parsed;
    if (typeof state.pet === "undefined") state.pet = false;
    if (typeof state.homeLevel !== "number") state.homeLevel = 0;
    if (typeof state.jobLevel !== "number") state.jobLevel = 0;
    if (typeof state.trips !== "number") state.trips = 0;
    if (typeof state.friends !== "number") state.friends = 0;
    if (typeof state.partner !== "string") state.partner = "";
    if (typeof state.relationship !== "number") state.relationship = 0;
    if (typeof state.committed !== "boolean") state.committed = false;
    if (typeof state.married !== "boolean") state.married = false;
    if (typeof state.dates !== "number") state.dates = 0;
    var log = document.getElementById("log");
    log.innerHTML = "";
    for (var i = 0; i < state.logs.length; i++) {
      appendLogEntry(log, state.logs[i].age, state.logs[i].text);
    }
    log.scrollTop = log.scrollHeight;

    document.getElementById("choice-box").style.display = "none";
    document.getElementById("main-controls").style.display = "";
    updateUI();
    return true;
  } catch (e) {
    return false;
  }
}


function readDateLeaderboard() {
  try {
    var saved = JSON.parse(localStorage.getItem(LEADERBOARD_KEY) || "[]");
    return isArray(saved) ? saved : [];
  } catch (e) { return []; }
}

function archiveCurrentLife() {
  if (!state || typeof state.age !== "number" || !state.name || state.age === 0) return;
  var board = readDateLeaderboard();
  board.push({ name: state.name, dates: Number(state.dates) || 0, age: state.age });
  board.sort(function(a, b) { return b.dates - a.dates; });
  board = board.slice(0, 10);
  try { localStorage.setItem(LEADERBOARD_KEY, JSON.stringify(board)); } catch (e) {}
}

function renderDateLeaderboard() {
  var list = document.getElementById("date-leaderboard");
  if (!list) return;
  while (list.firstChild) list.removeChild(list.firstChild);
  var board = readDateLeaderboard();
  if (state && state.name) {
    board.push({ name: state.name + " (Current)", dates: Number(state.dates) || 0, age: state.age || 0 });
  }
  board.sort(function(a, b) { return b.dates - a.dates; });
  board = board.slice(0, 10);
  if (!board.length) {
    var empty = document.createElement("li");
    empty.appendChild(document.createTextNode("No lives recorded yet. Finish a life to save its score."));
    list.appendChild(empty);
    return;
  }
  for (var i = 0; i < board.length; i++) {
    var item = document.createElement("li");
    item.appendChild(document.createTextNode("#" + (i + 1) + " " + board[i].name + " — " + board[i].dates + " date" + (board[i].dates === 1 ? "" : "s")));
    list.appendChild(item);
  }
}

function resetGame() {
  archiveCurrentLife();
  var fName = firstNames[Math.floor(Math.random() * firstNames.length)];
  var lName = lastNames[Math.floor(Math.random() * lastNames.length)];
  state = {
    name: fName + " " + lName,
    age: 0,
    bank: 0,
    happy: 70 + Math.floor(Math.random() * 25),
    health: 75 + Math.floor(Math.random() * 25),
    smarts: 40 + Math.floor(Math.random() * 50),
    looks: 40 + Math.floor(Math.random() * 50),
    alive: true,
    pet: false,
    homeLevel: 0,
    jobLevel: 0,
    trips: 0,
    friends: 0,
    partner: "",
    relationship: 0,
    committed: false,
    married: false,
    dates: 0,
    logs: []
  };
  document.getElementById("log").innerHTML = "";
  document.getElementById("choice-box").style.display = "none";
  document.getElementById("main-controls").style.display = "";
  addLog("You were born as " + state.name + ".");
  updateUI();
  saveGame();
}

function addLog(text) {
  state.logs.push({ age: state.age, text: text });
  if (state.logs.length > 100) state.logs.shift();

  var log = document.getElementById("log");
  appendLogEntry(log, state.age, text);
  log.scrollTop = log.scrollHeight;
}

function updateUI() {
  setText(document.getElementById("char-name"), state.name);
  var stage = "Infant";
  if (state.age >= 5) stage = "Child";
  if (state.age >= 13) stage = "Teenager";
  if (state.age >= 18) stage = "Adult";
  if (state.age >= 65) stage = "Senior";
  if (!state.alive) stage = "Deceased";

  document.getElementById("char-meta").textContent = "Age " + state.age + " \u2022 " + stage;
  setText(document.getElementById("bank-display"), "$" + formatMoney(state.bank));
  var extras = document.getElementById("life-extras");
  if (extras) extras.textContent = "Home: " + (state.homeLevel ? "Level " + state.homeLevel : "None") + " · Pet: " + (state.pet ? "Yes" : "No") + " · Career: " + (state.jobLevel ? "Level " + state.jobLevel : "Starter") + " · Trips: " + state.trips;
  var social = document.getElementById("relationship-display");
  if (social) social.textContent = "Social: " + (state.partner ? state.partner + (state.married ? " (Married)" : state.committed ? " (Partner)" : " (Dating)") : "No partner") + " · Friends: " + state.friends + " · Dates: " + (state.dates || 0);
  renderDateLeaderboard();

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
    addLog("You passed away peacefully at age " + state.age + " with $" + formatMoney(state.bank) + " to your name.");
    updateUI();
    saveGame();
    return;
  }

  var validDilemmas = [];
  for (var di = 0; di < dilemmas.length; di++) {
    if (state.age >= dilemmas[di].minAge && state.age <= dilemmas[di].maxAge) validDilemmas.push(dilemmas[di]);
  }
  if (validDilemmas.length > 0 && Math.random() < 0.35) {
    triggerDilemma(validDilemmas[Math.floor(Math.random() * validDilemmas.length)]);
    updateUI();
    saveGame();
    return;
  }

  var validEvents = [];
  for (var ei = 0; ei < randomEvents.length; ei++) {
    if (state.age >= randomEvents[ei].minAge && state.age <= randomEvents[ei].maxAge) validEvents.push(randomEvents[ei]);
  }
  if (validEvents.length > 0) {
    var ev = validEvents[Math.floor(Math.random() * validEvents.length)];
    applyEffects(ev);
    addLog(ev.text);
  } else {
    addLog("Another quiet year passed by.");
  }

  updateUI();
  saveGame();
}

function triggerDilemma(dilemma) {
  var box = document.getElementById("choice-box");
  var prompt = document.getElementById("choice-prompt");
  var btnContainer = document.getElementById("choice-buttons");

  document.getElementById("main-controls").style.display = "none";
  box.style.display = "block";
  prompt.textContent = dilemma.prompt;
  btnContainer.innerHTML = "";

  dilemma.options.forEach(function(opt) {
    var btn = document.createElement("button");
    btn.className = "choice-btn";
    btn.textContent = "\u25B8 " + opt.label;
    btn.onclick = function() {
      applyEffects(opt);
      addLog(opt.result);
      box.style.display = "none";
      document.getElementById("main-controls").style.display = "";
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
      var pay = 25 + Math.floor(Math.random() * 50) + state.jobLevel * 20;
      state.bank += pay;
      state.happy = clamp(state.happy - 2);
      addLog("You picked up a quick odd job and earned $" + pay + ".");
    }
  } else if (type === "pet") {
    if (state.pet) addLog("Your pet is already part of the family.");
    else if (state.bank < 150) addLog("You need $150 to adopt a pet.");
    else { state.bank -= 150; state.pet = true; state.happy = clamp(state.happy + 12); addLog("You adopted a pet! Your new companion makes you happier."); }
  } else if (type === "home") {
    var homeCost = (state.homeLevel + 1) * 1000;
    if (state.bank < homeCost) addLog("You need $" + formatMoney(homeCost) + " to upgrade your home.");
    else { state.bank -= homeCost; state.homeLevel++; state.happy = clamp(state.happy + 8); addLog("You upgraded your home to level " + state.homeLevel + "."); }
  } else if (type === "career") {
    if (state.age < 16) addLog("You need to be at least 16 to build a career.");
    else { state.jobLevel++; state.bank += state.jobLevel * 100; state.smarts = clamp(state.smarts + 2); addLog("You earned a career promotion and received a $" + (state.jobLevel * 100) + " bonus!"); }
  } else if (type === "travel") {
    if (state.bank < 250) addLog("You need $250 for a weekend trip.");
    else { state.bank -= 250; state.trips++; state.happy = clamp(state.happy + 15); state.smarts = clamp(state.smarts + 3); addLog("You explored somewhere new and made a great memory."); }
  } else if (type === "hobby") {
    state.happy = clamp(state.happy + 5);
    state.smarts = clamp(state.smarts + 2);
    addLog("You spent time on a hobby and learned something new.");
  } else if (type === "shop") {
    if (state.bank < 100) addLog("You need $100 to buy a new outfit.");
    else { state.bank -= 100; state.looks = clamp(state.looks + 10); state.happy = clamp(state.happy + 4); addLog("You bought a new outfit and refreshed your style."); }
  } else if (type === "social") {
    if (state.age < 13) addLog("You are still little. You can make friends as you grow up!");
    else if (state.partner) addLog("You are already getting to know " + state.partner + ".");
    else { var names = ["Alex", "Jordan", "Taylor", "Morgan", "Casey", "Riley", "Jamie"]; state.partner = names[Math.floor(Math.random() * names.length)]; state.relationship = 10; state.happy = clamp(state.happy + 5); addLog("You met " + state.partner + "! You started chatting and got along well."); }
  } else if (type === "friend") {
    if (state.age < 5) addLog("You are too young to plan a hangout.");
    else { state.friends = Math.min(20, state.friends + 1); state.happy = clamp(state.happy + 7); addLog("You spent time with friends and made some great memories. (Friends: " + state.friends + ")"); }
  } else if (type === "date") {
    if (state.age < 16) addLog("You can start going on dates when you are 16.");
    else if (!state.partner) addLog("Meet someone first before planning a date.");
    else if (state.married) addLog("You planned a lovely day together with your spouse.");
    else { state.relationship = Math.min(100, state.relationship + 20); state.dates = (state.dates || 0) + 1; state.happy = clamp(state.happy + 10); addLog("You and " + state.partner + " went on a fun, thoughtful date. Your bond grew stronger."); }
  } else if (type === "commit") {
    if (state.age < 16) addLog("You can make a relationship official when you are 16.");
    else if (!state.partner) addLog("Meet someone first.");
    else if (state.committed || state.married) addLog("Your relationship is already official.");
    else if (state.relationship < 50) addLog("Spend more time together before making it official.");
    else { state.committed = true; state.happy = clamp(state.happy + 8); addLog("You and " + state.partner + " decided to make your relationship official!"); }
  } else if (type === "marry") {
    if (state.age < 18) addLog("Marriage is only available once your character is an adult (18+).");
    else if (!state.partner || !state.committed) addLog("You need an official relationship before getting married.");
    else if (state.relationship < 80) addLog("Build an even stronger bond before getting married.");
    else if (state.married) addLog("You are already married!");
    else { state.married = true; state.happy = clamp(state.happy + 15); addLog("You and " + state.partner + " got married in a celebration with friends and family!"); }
  } else if (type === "mission") {
    var today = new Date().getFullYear() + "-" + new Date().getMonth() + "-" + new Date().getDate();
    var claimed = "";
    try { claimed = localStorage.getItem("eink_life_daily_mission") || ""; } catch (e) {}
    if (claimed === today) addLog("You already completed today's mission. Come back tomorrow.");
    else {
      try { localStorage.setItem("eink_life_daily_mission", today); } catch (e) {}
      state.bank += 100; state.happy = clamp(state.happy + 5);
      addLog("Daily mission complete: you made time for yourself. Reward: $100 and +5 Happiness!");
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

function bindClick(id, handler) {
  var element = document.getElementById(id);
  if (!element) return;
  if (element.addEventListener) element.addEventListener("click", handler, false);
  else element.onclick = handler;
}

bindClick("btn-age", ageUp);
bindClick("btn-study", function() { doActivity("study"); });
bindClick("btn-exercise", function() { doActivity("exercise"); });
bindClick("btn-work", function() { doActivity("work"); });
bindClick("btn-pet", function() { doActivity("pet"); });
bindClick("btn-home", function() { doActivity("home"); });
bindClick("btn-career", function() { doActivity("career"); });
bindClick("btn-travel", function() { doActivity("travel"); });
bindClick("btn-hobby", function() { doActivity("hobby"); });
bindClick("btn-shop", function() { doActivity("shop"); });
bindClick("btn-mission", function() { doActivity("mission"); });
bindClick("btn-social", function() { doActivity("social"); });
bindClick("btn-friend", function() { doActivity("friend"); });
bindClick("btn-date", function() { doActivity("date"); });
bindClick("btn-commit", function() { doActivity("commit"); });
bindClick("btn-marry", function() { doActivity("marry"); });
bindClick("btn-reset", resetGame);

if (!loadGame()) {
  resetGame();
}
