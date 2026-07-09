/* ═══════════════════════════════════════════════
   PDF Quiz Trainer — Frontend Application
   ═══════════════════════════════════════════════ */

const state = {
  files: [],
  bank: [],             // All parsed questions from the uploaded Markdown
  questions: [],        // Questions selected for the current quiz
  answers: new Map(),   // id → { selected: [], text: "" }
  checked: new Map(),   // id → { correct, score, message }
  pool: loadPool(),     // { [id]: { question, consecutiveCorrect } }
  timer: null,
  timerSeconds: 0,
  timerTotal: 45 * 60,  // 45 minutes for exam
  quizSubmitted: false,
};

/* ─── DOM References ─── */
const els = {
  pdfInput:           document.getElementById("pdfInput"),
  quizType:           document.getElementById("quizType"),
  questionCount:      document.getElementById("questionCount"),
  questionCountOut:   document.getElementById("questionCountOut"),
  questionCountGroup: document.getElementById("questionCountGroup"),
  focusMode:          document.getElementById("focusMode"),
  extractBtn:         document.getElementById("extractBtn"),
  generateBtn:        document.getElementById("generateBtn"),
  resetBtn:           document.getElementById("resetBtn"),
  fileCount:          document.getElementById("fileCount"),
  questionTotal:      document.getElementById("questionTotal"),
  scoreNow:           document.getElementById("scoreNow"),
  answeredCount:      document.getElementById("answeredCount"),
  weakCount:          document.getElementById("weakCount"),
  sourceMode:         document.getElementById("sourceMode"),
  status:             document.getElementById("status"),
  questionList:       document.getElementById("questionList"),
  sessionTitle:       document.getElementById("sessionTitle"),
  timerBar:           document.getElementById("timerBar"),
  timerFill:          document.getElementById("timerFill"),
  timerText:          document.getElementById("timerText"),
  questionNav:        document.getElementById("questionNav"),
  submitBar:          document.getElementById("submitBar"),
  submitQuizBtn:      document.getElementById("submitQuizBtn"),
  resultsOverlay:     document.getElementById("resultsOverlay"),
  resultsTitle:       document.getElementById("resultsTitle"),
  scoreCircle:        document.getElementById("scoreCircle"),
  scoreValue:         document.getElementById("scoreValue"),
  scoreLabel:         document.getElementById("scoreLabel"),
  resultsBreakdown:   document.getElementById("resultsBreakdown"),
  newQuizBtn:         document.getElementById("newQuizBtn"),
  closeResultsBtn:    document.getElementById("closeResultsBtn"),
};

/* ─── Event Listeners ─── */
els.pdfInput.addEventListener("change", () => {
  state.files = [...els.pdfInput.files];
  state.bank = [];
  state.questions = [];
  state.answers.clear();
  state.checked.clear();
  state.quizSubmitted = false;
  els.generateBtn.disabled = true;
  setStatus(`${state.files.length} fișiere selectate. Apasă „Încarcă Banca".`);
  renderStats();
  renderQuestions();
});

els.questionCount.addEventListener("input", () => {
  els.questionCountOut.value = els.questionCount.value;
});

els.quizType.addEventListener("change", syncQuizType);
els.extractBtn.addEventListener("click", loadBank);
els.generateBtn.addEventListener("click", generateQuiz);
els.resetBtn.addEventListener("click", resetProgress);
els.submitQuizBtn.addEventListener("click", submitQuiz);

els.newQuizBtn.addEventListener("click", () => {
  els.resultsOverlay.classList.remove("active");
  if (state.bank.length) generateQuiz();
});

els.closeResultsBtn.addEventListener("click", () => {
  els.resultsOverlay.classList.remove("active");
});

syncQuizType();
renderStats();

/* ─── Load Bank from Backend Parser ─── */
async function loadBank() {
  if (!state.files.length) { setStatus("Alege un fișier Markdown mai întâi."); return; }
  setBusy(true, "Încarc și parsez banca de întrebări...");
  try {
    const form = new FormData();
    state.files.forEach((f) => form.append("files", f));
    
    const response = await fetch("/api/parse-bank", { method: "POST", body: form });
    if (!response.ok) throw new Error("Eroare la parsarea fișierului.");
    
    const data = await response.json();
    state.bank = data.bank || [];
    
    if (state.bank.length === 0) throw new Error("Nu am găsit întrebări valide în fișier (lipsesc delimitatorii --- sau ID-urile).");
    
    els.generateBtn.disabled = false;
    setStatus(`Bancă încărcată: ${state.bank.length} întrebări disponibile. Apasă „Începe Quiz-ul".`);
  } catch (e) {
    setStatus(`Eroare: ${e.message}`);
  } finally {
    setBusy(false);
    renderStats();
  }
}

/* ─── Generate Quiz ─── */
function generateQuiz() {
  if (!state.bank.length) return;
  stopTimer();
  state.quizSubmitted = false;
  setBusy(true, "Selecție întrebări...");

  try {
    const quizType = els.quizType.value;
    const isExam = quizType === "exam";

    if (isExam) {
      state.questions = generateExamBlueprint();
      els.sessionTitle.textContent = "Examen — 9 întrebări";
      els.sourceMode.textContent = "Examen (Blueprint)";
    } else {
      const count = Number(els.questionCount.value);
      const prioritizeWeak = els.focusMode.value === "weak";
      state.questions = generatePracticeQuiz(count, prioritizeWeak);
      els.sessionTitle.textContent = "Quiz Antrenament";
      els.sourceMode.textContent = prioritizeWeak ? "Sistem Adaptiv" : "Mix Echilibrat";
    }

    state.answers.clear();
    state.checked.clear();

    setStatus(`${state.questions.length} întrebări pregătite. Mult succes!`);
    renderQuestions();
    renderQuestionNav();

    // Start timer for exam mode
    if (isExam) {
      startTimer();
      els.submitBar.classList.add("active");
    } else {
      els.submitBar.classList.remove("active");
    }
  } catch (e) {
    setStatus(`Eroare selecție: ${e.message}`);
  } finally {
    setBusy(false);
    renderStats();
  }
}

/* ─── Selection Algorithms ─── */
function generatePracticeQuiz(targetCount, prioritizeWeak) {
  // Pool active consists of questions with consecutiveCorrect < 2
  const activePoolKeys = Object.keys(state.pool).filter(id => state.pool[id].consecutiveCorrect < 2);
  const weakBankItems = state.bank.filter(q => activePoolKeys.includes(q.id));
  const otherItems = state.bank.filter(q => !activePoolKeys.includes(q.id));
  
  let selected = [];
  
  if (prioritizeWeak && weakBankItems.length > 0) {
    // Max 50% of the quiz from weak items, but if bank is small, adjust
    const maxWeak = Math.min(Math.ceil(targetCount * 0.5), weakBankItems.length);
    selected = shuffleArray(weakBankItems).slice(0, maxWeak);
  } else if (!prioritizeWeak && weakBankItems.length > 0) {
    // Balanced mode: still include some weak items, max 20%
    const maxWeak = Math.min(Math.ceil(targetCount * 0.2), weakBankItems.length);
    selected = shuffleArray(weakBankItems).slice(0, maxWeak);
  }

  // Fill the rest with other items
  const needed = targetCount - selected.length;
  if (needed > 0) {
    const randomFresh = shuffleArray(otherItems).slice(0, needed);
    selected = [...selected, ...randomFresh];
  }

  // If we still need more and we have remaining weak items (e.g. they requested more questions than fresh ones available)
  if (selected.length < targetCount && weakBankItems.length > selected.length) {
    const unusedWeak = weakBankItems.filter(q => !selected.includes(q));
    const extraNeeded = targetCount - selected.length;
    selected = [...selected, ...shuffleArray(unusedWeak).slice(0, extraNeeded)];
  }

  return shuffleArray(selected);
}

function generateExamBlueprint() {
  const selected = [];
  const bank = [...state.bank];
  
  // Blueprint spec
  const blueprint = [
    { type: 'multiple_choice_partial', isNegative: false, count: 2 },
    { type: 'multiple_choice_all_or_nothing', isNegative: true, count: 1 },  // 1x not-characteristic
    { type: 'multiple_choice_all_or_nothing', isNegative: false, count: 1 }, // 1x normal aon
    { type: 'short_answer', isNegative: false, count: 1 },
    { type: 'essay', isNegative: false, count: 2 },
    { type: 'code', isNegative: false, count: 2 }
  ];

  for (const req of blueprint) {
    // Filter matching questions
    const candidates = bank.filter(q => 
      q.type === req.type && 
      (req.isNegative ? q.isNegative === true : !q.isNegative) &&
      !selected.includes(q)
    );
    
    // Pick the required amount
    const picked = shuffleArray(candidates).slice(0, req.count);
    selected.push(...picked);
  }

  // If blueprint didn't yield exactly 9 (e.g. missing code questions in bank), fill remaining randomly
  let needed = 9 - selected.length;
  if (needed > 0) {
    const remaining = shuffleArray(bank.filter(q => !selected.includes(q)));
    selected.push(...remaining.slice(0, needed));
  }

  return shuffleArray(selected);
}


/* ─── Timer ─── */
function startTimer() {
  stopTimer();
  state.timerSeconds = state.timerTotal;
  els.timerBar.classList.add("active");
  updateTimerDisplay();
  state.timer = setInterval(() => {
    state.timerSeconds--;
    updateTimerDisplay();
    if (state.timerSeconds <= 0) {
      stopTimer();
      submitQuiz();
    }
  }, 1000);
}

function stopTimer() {
  if (state.timer) {
    clearInterval(state.timer);
    state.timer = null;
  }
  els.timerBar.classList.remove("active");
}

function updateTimerDisplay() {
  const m = Math.floor(state.timerSeconds / 60);
  const s = state.timerSeconds % 60;
  els.timerText.textContent = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  const pct = (state.timerSeconds / state.timerTotal) * 100;
  els.timerFill.style.width = `${pct}%`;
  els.timerFill.classList.toggle("warning", pct < 20);
}

/* ─── Submit Quiz ─── */
function submitQuiz() {
  stopTimer();
  state.quizSubmitted = true;

  // Auto-check all unanswered questions
  state.questions.forEach((q) => {
    if (!state.checked.has(q.id)) {
      checkQuestion(q.id, true);
    }
  });

  showResults();
}

/* ─── Results Screen ─── */
function showResults() {
  const totalPoints = state.questions.reduce((s, q) => s + q.points, 0);
  const earnedPoints = [...state.checked.values()].reduce((s, r) => s + r.score, 0);
  const pct = totalPoints > 0 ? Math.round((earnedPoints / totalPoints) * 100) : 0;

  // Animate score circle
  els.scoreCircle.style.setProperty("--score-pct", "0");
  els.scoreValue.textContent = `${pct}%`;

  const isExam = els.quizType.value === "exam";
  els.resultsTitle.textContent = isExam ? "Rezultate examen" : "Rezultate quiz";

  if (pct >= 90) els.scoreLabel.textContent = "Excelent! 🎉";
  else if (pct >= 70) els.scoreLabel.textContent = "Bine! Continuă antrenamentul.";
  else if (pct >= 50) els.scoreLabel.textContent = "Satisfăcător. Repetă punctele slabe.";
  else els.scoreLabel.textContent = "Trebuie să studiezi mai mult.";

  // Breakdown by type
  const byType = {};
  state.questions.forEach((q) => {
    const label = typeLabel(q.type);
    if (!byType[label]) byType[label] = { earned: 0, total: 0, count: 0 };
    byType[label].total += q.points;
    byType[label].count++;
    const r = state.checked.get(q.id);
    if (r) byType[label].earned += r.score;
  });

  const correctCount = [...state.checked.values()].filter((r) => r.correct).length;
  // Weak pool size (only items with consecutiveCorrect < 2)
  const weakPoolSize = Object.values(state.pool).filter(p => p.consecutiveCorrect < 2).length;

  let html = `
    <div class="breakdown-row"><span>Punctaj total</span><span>${earnedPoints.toFixed(1)} / ${totalPoints}</span></div>
    <div class="breakdown-row"><span>Răspunsuri corecte</span><span>${correctCount} / ${state.questions.length}</span></div>
    <div class="breakdown-row"><span>Întrebări de repetat</span><span>${weakPoolSize}</span></div>
  `;

  for (const [type, data] of Object.entries(byType)) {
    const typePct = data.total > 0 ? Math.round((data.earned / data.total) * 100) : 0;
    html += `<div class="breakdown-row"><span>${type} (${data.count})</span><span>${typePct}%</span></div>`;
  }

  if (isExam) {
    const elapsed = state.timerTotal - state.timerSeconds;
    const mm = Math.floor(elapsed / 60);
    const ss = elapsed % 60;
    html += `<div class="breakdown-row"><span>Timp folosit</span><span>${mm}m ${ss}s</span></div>`;
  }

  els.resultsBreakdown.innerHTML = html;
  els.resultsOverlay.classList.add("active");

  // Animate the circle
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      els.scoreCircle.style.setProperty("--score-pct", String(pct));
    });
  });
}

/* ─── Render Questions ─── */
function renderQuestions() {
  if (!state.questions.length) {
    els.questionList.innerHTML = `<div class="empty-state"><h3>Quiz-ul tău va apărea aici</h3><p>Banca ta de întrebări Markdown va asigura experiența optimă de învățare.</p></div>`;
    els.questionNav.classList.remove("active");
    return;
  }

  els.questionList.innerHTML = "";
  state.questions.forEach((q, i) => {
    const card = document.createElement("article");
    card.className = "question-card";
    card.id = `card-${q.id}`;
    card.dataset.id = q.id;
    card.style.animationDelay = `${Math.min(i * 0.04, 0.4)}s`;
    card.innerHTML = buildQuestionHTML(q, i);

    // Wire up buttons
    const checkBtn = card.querySelector("[data-check]");
    const showBtn = card.querySelector("[data-show]");
    if (checkBtn) checkBtn.addEventListener("click", () => checkQuestion(q.id));
    if (showBtn) showBtn.addEventListener("click", () => showAnswer(q.id));

    els.questionList.appendChild(card);
  });

  renderStats();
}

function buildQuestionHTML(q, index) {
  const feedback = state.checked.get(q.id);
  const isWeak = state.pool[q.id] && state.pool[q.id].consecutiveCorrect < 2;
  const typeClass = getTypeClass(q.type, q.isNegative);

  return `
    <div class="question-head">
      <div class="question-meta">
        <span class="pill">${index + 1}</span>
        <span class="pill ${typeClass}">${typeLabel(q.type)}</span>
        ${q.isNegative ? `<span class="pill type-negative">Nu este o caracteristică</span>` : ""}
        ${isWeak ? `<span class="pill weak-pill">Greșeală din istoric</span>` : `<span class="pill">${esc(q.topic)}</span>`}
      </div>
      <span class="points-badge">${q.points}p</span>
    </div>
    <div class="prompt">${esc(q.prompt).replace(/\n/g, '<br>')}</div>
    ${buildAnswerArea(q)}
    <div class="card-actions">
      <button class="primary-btn inline" type="button" data-check>Verifică</button>
      <button class="ghost-btn" type="button" data-show>Arată răspunsul</button>
    </div>
    ${feedback
      ? `<div class="feedback ${feedback.correct ? "good" : "bad"}" data-feedback>${formatFeedback(q, feedback)}</div>`
      : `<div class="feedback hidden" data-feedback></div>`
    }
  `;
}

function buildAnswerArea(q) {
  if (q.type === "short_answer") {
    return `<input type="text" class="short-input" placeholder="Scrie răspunsul (1-3 cuvinte)..." data-answer-input>`;
  }

  if (q.options?.length) {
    return `<div class="options">${q.options.map((o) => `
      <label class="option">
        <input type="checkbox" name="${q.id}" value="${escAttr(o.id)}">
        <span>${esc(o.text)}</span>
      </label>`).join("")}
    </div>`;
  }

  if (q.type === "code") {
    return `<textarea class="answer-box code-like" placeholder="Scrie codul tău aici..." data-answer-text></textarea>`;
  }

  // essay
  return `<textarea class="answer-box" placeholder="Argumentează răspunsul tău aici..." data-answer-text></textarea>`;
}

/* ─── Check / Grade Question ─── */
function checkQuestion(id, silent = false) {
  const q = state.questions.find((x) => x.id === id);
  if (!q) return;
  const card = document.getElementById(`card-${q.id}`);
  if (!card) return;

  const selected = [...card.querySelectorAll("input[type=checkbox]:checked")].map((i) => i.value);
  const textInput = card.querySelector("[data-answer-text]")?.value?.trim() || "";
  const shortInput = card.querySelector("[data-answer-input]")?.value?.trim() || "";

  const answer = { selected, text: textInput || shortInput };
  state.answers.set(id, answer);

  const result = grade(q, answer);
  state.checked.set(id, result);
  updatePool(id, result.correct);

  // Update card UI
  const feedbackEl = card.querySelector("[data-feedback]");
  if (feedbackEl) {
    feedbackEl.className = `feedback ${result.correct ? "good" : "bad"}`;
    feedbackEl.innerHTML = formatFeedback(q, result);
  }

  // Highlight options
  if (q.options?.length) {
    highlightOptions(card, q, selected);
  }

  renderStats();
  updateNavDot(id, result.correct);
}

function grade(q, answer) {
  // MCQ types
  if (q.options?.length) {
    const correctIds = q.options.filter((o) => o.correct).map((o) => o.id);
    const wrongSel = answer.selected.filter((id) => !correctIds.includes(id));
    const rightSel = answer.selected.filter((id) => correctIds.includes(id));
    const allRight = correctIds.length === rightSel.length && wrongSel.length === 0;

    // All-or-nothing (and not-characteristic)
    if (q.type === "multiple_choice_all_or_nothing") {
      return {
        correct: allRight,
        score: allRight ? q.points : 0,
        message: allRight ? "Corect! Toate variantele selectate sunt corecte." : "Greșit. La acest tip de întrebare trebuie ales fix setul corect, fără greșeli.",
      };
    }

    // Partial credit: any wrong selection = 0
    if (wrongSel.length > 0) {
      return {
        correct: false,
        score: 0,
        message: `Greșit. Ai selectat ${wrongSel.length} variantă(e) incorectă(e). Orice selecție greșită anulează punctajul întrebării.`,
      };
    }

    // Partial credit: only correct selected (maybe not all)
    const score = (rightSel.length / Math.max(correctIds.length, 1)) * q.points;
    const isPartial = rightSel.length > 0 && rightSel.length < correctIds.length;
    return {
      correct: rightSel.length > 0, // Mark wrong if none selected
      score: Math.round(score * 10) / 10,
      message: isPartial
        ? `Punctaj parțial: ai identificat ${rightSel.length} din ${correctIds.length} răspunsuri corecte, fără să greșești.`
        : (allRight ? "Corect! Perfect." : "Niciun răspuns selectat."),
    };
  }

  // Short answer
  if (q.type === "short_answer") {
    const userAnswer = answer.text.toLowerCase().trim();
    // Allow matching if correctAnswers is populated
    let isCorrect = false;
    if (q.correctAnswers && q.correctAnswers.length > 0) {
      isCorrect = q.correctAnswers.some((ca) => ca.toString().toLowerCase().trim() === userAnswer);
    } else {
      isCorrect = userAnswer.length > 0; // fallback if no answer provided in MD
    }
    
    return {
      correct: isCorrect,
      score: isCorrect ? q.points : 0,
      message: isCorrect
        ? "Corect!"
        : (q.correctAnswers?.length ? `Greșit. Variante acceptate: ${q.correctAnswers.join(" | ")}.` : "Eroare: Nu e definit niciun răspuns în bancă."),
    };
  }

  // Essay / Code — mark as "needs review" if they wrote something substantial
  const minLength = q.type === "code" ? 10 : 20;
  const wrote = answer.text.length >= minLength;
  return {
    correct: wrote,
    score: wrote ? q.points : 0,
    message: wrote
      ? "Răspuns înregistrat. Compară cu rubrica și explicația pentru autoevaluare."
      : `Prea scurt pentru a fi considerat un răspuns complet.`,
  };
}

function highlightOptions(card, q, selected) {
  const correctIds = q.options.filter((o) => o.correct).map((o) => o.id);

  card.querySelectorAll(".option").forEach((optEl) => {
    const input = optEl.querySelector("input");
    const val = input.value;
    const isCorrect = correctIds.includes(val);
    const isSelected = selected.includes(val);

    optEl.classList.remove("correct-highlight", "wrong-highlight", "missed-highlight");

    if (isSelected && isCorrect) {
      optEl.classList.add("correct-highlight");
    } else if (isSelected && !isCorrect) {
      optEl.classList.add("wrong-highlight");
    } else if (!isSelected && isCorrect) {
      optEl.classList.add("missed-highlight");
    }
  });
}

function formatFeedback(q, result) {
  let html = `<strong>${result.score.toFixed(1)} / ${q.points} pct</strong> <span>${esc(result.message)}</span>`;
  if (q.explanation) {
    html += `<br><small>${esc(q.explanation)}</small>`;
  }
  return html;
}

/* ─── Show Answer ─── */
function showAnswer(id) {
  const q = state.questions.find((x) => x.id === id);
  if (!q) return;
  const card = document.getElementById(`card-${q.id}`);
  if (!card) return;

  const feedbackEl = card.querySelector("[data-feedback]");
  if (!feedbackEl) return;

  let html = `<strong>Model / Răspuns corect</strong>`;

  // Show correct options
  if (q.options?.length) {
    highlightOptions(card, q, []);
  }

  // Short answer
  if (q.correctAnswers?.length) {
    html += `<br><span>Variante: ${q.correctAnswers.join(" | ")}</span>`;
  }

  // Rubric
  if (q.rubric?.length) {
    html += `<br><small><strong>Criterii:</strong> <ul>${q.rubric.map((r) => `<li>${esc(r)}</li>`).join("")}</ul></small>`;
  }

  // Explanation
  if (q.explanation) {
    html += `<br><small>${esc(q.explanation)}</small>`;
  }

  feedbackEl.className = "feedback";
  feedbackEl.innerHTML = html;
}

/* ─── Spaced Repetition Pool ─── */
function updatePool(id, isCorrect) {
  if (!state.pool[id]) {
    state.pool[id] = { consecutiveCorrect: 0 };
  }

  if (isCorrect) {
    state.pool[id].consecutiveCorrect += 1;
    // 2 consecutive correct -> removed from active priority tracking
    // We don't delete it completely so we can track stats, but it's >= 2
  } else {
    state.pool[id].consecutiveCorrect = 0; // reset
  }

  savePool();
}

function loadPool() {
  try { return JSON.parse(localStorage.getItem("pdfQuizPool")) || {}; } catch { return {}; }
}

function savePool() {
  localStorage.setItem("pdfQuizPool", JSON.stringify(state.pool));
}

function resetProgress() {
  state.pool = {};
  state.answers.clear();
  state.checked.clear();
  localStorage.removeItem("pdfQuizPool");
  setStatus("Istoricul punctelor slabe a fost șters din browser.");
  renderStats();
}

/* ─── Question Navigation ─── */
function renderQuestionNav() {
  if (!state.questions.length) {
    els.questionNav.classList.remove("active");
    return;
  }

  els.questionNav.classList.add("active");
  els.questionNav.innerHTML = state.questions.map((q, i) => `
    <button class="nav-dot" data-nav="${q.id}" title="Întrebarea ${i + 1}">${i + 1}</button>
  `).join("");

  els.questionNav.querySelectorAll(".nav-dot").forEach((dot) => {
    dot.addEventListener("click", () => {
      const card = document.getElementById(`card-${dot.dataset.nav}`);
      if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  });
}

function updateNavDot(id, correct) {
  const dot = els.questionNav.querySelector(`[data-nav="${CSS.escape(id)}"]`);
  if (dot) {
    dot.classList.remove("answered", "wrong");
    dot.classList.add(correct ? "answered" : "wrong");
  }
}

/* ─── Stats ─── */
function renderStats() {
  const answered = state.checked.size;
  const maxPts = [...state.checked.entries()].reduce(
    (s, [id]) => s + (state.questions.find((q) => q.id === id)?.points || 0), 0
  );
  const score = [...state.checked.values()].reduce((s, r) => s + r.score, 0);

  els.fileCount.textContent = state.files.length;
  els.questionTotal.textContent = state.bank.length;
  els.answeredCount.textContent = answered;
  
  // Weak count = items in pool with < 2 consecutive corrects that ALSO exist in the current loaded bank
  const weakCount = state.bank.filter(q => state.pool[q.id] && state.pool[q.id].consecutiveCorrect < 2).length;
  els.weakCount.textContent = weakCount;
  
  els.scoreNow.textContent = maxPts ? `${Math.round((score / maxPts) * 100)}%` : "0%";
}

/* ─── UI Helpers ─── */
function syncQuizType() {
  const isExam = els.quizType.value === "exam";
  els.questionCount.disabled = isExam;
  els.questionCountOut.value = isExam ? "9" : els.questionCount.value;
  els.questionCountGroup.classList.toggle("muted-control", isExam);
  els.focusMode.disabled = isExam;
}

function setBusy(busy, msg) {
  els.extractBtn.disabled = busy;
  els.generateBtn.disabled = busy || !state.bank.length;
  if (msg) setStatus(msg);
}

function setStatus(msg) { els.status.textContent = msg; }

function typeLabel(type) {
  const labels = {
    multiple_choice_partial: "Multiple-Choice (Parțial)",
    multiple_choice_all_or_nothing: "Multiple-Choice (All-or-nothing)",
    short_answer: "Răspuns Scurt",
    essay: "Eseu",
    code: "Cod",
  };
  return labels[type] || type.replace(/_/g, " ");
}

function getTypeClass(type, isNegative) {
  if (isNegative) return "type-negative";
  const classes = {
    multiple_choice_partial: "type-mcq",
    multiple_choice_all_or_nothing: "type-aon",
    short_answer: "type-short",
    essay: "type-essay",
    code: "type-code",
  };
  return classes[type] || "";
}

function esc(val = "") {
  return String(val).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

function escAttr(val = "") {
  return esc(val).replace(/`/g, "&#96;");
}

function shuffleArray(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}