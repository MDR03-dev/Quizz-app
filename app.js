/* ═══════════════════════════════════════════════
   PDF Quiz Trainer — Frontend Application
   ═══════════════════════════════════════════════ */

const state = {
  files: [],
  documents: [],
  questions: [],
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
  reviewWeakBtn:      document.getElementById("reviewWeakBtn"),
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
  state.documents = [];
  state.questions = [];
  state.answers.clear();
  state.checked.clear();
  state.quizSubmitted = false;
  els.generateBtn.disabled = true;
  setStatus(`${state.files.length} PDF-uri selectate. Apasă „Extrage textul".`);
  renderStats();
  renderQuestions();
});

els.questionCount.addEventListener("input", () => {
  els.questionCountOut.value = els.questionCount.value;
});

els.quizType.addEventListener("change", syncQuizType);
els.extractBtn.addEventListener("click", extractText);
els.generateBtn.addEventListener("click", generateQuiz);

els.reviewWeakBtn.addEventListener("click", () => {
  els.quizType.value = "practice";
  els.focusMode.value = "weak";
  syncQuizType();
  if (state.documents.length) generateQuiz();
});

els.resetBtn.addEventListener("click", resetProgress);
els.submitQuizBtn.addEventListener("click", submitQuiz);

els.newQuizBtn.addEventListener("click", () => {
  els.resultsOverlay.classList.remove("active");
  if (state.documents.length) generateQuiz();
});

els.closeResultsBtn.addEventListener("click", () => {
  els.resultsOverlay.classList.remove("active");
});

syncQuizType();
renderStats();

/* ─── Extract Text from PDFs ─── */
async function extractText() {
  if (!state.files.length) { setStatus("Alege PDF-uri mai întâi."); return; }
  setBusy(true, "Extrag textul din PDF-uri...");
  try {
    const form = new FormData();
    state.files.forEach((f) => form.append("pdfs", f));
    const data = await postForm("/api/extract", form);
    state.documents = data.documents || [];
    els.generateBtn.disabled = !state.documents.length;
    setStatus(`Text extras cu succes (${data.totalCharacters.toLocaleString("ro-RO")} caractere). Poți genera quiz-ul.`);
  } catch (e) {
    setStatus(`Eroare: ${e.message}`);
  } finally {
    setBusy(false);
    renderStats();
  }
}

/* ─── Generate Quiz ─── */
async function generateQuiz() {
  if (!state.documents.length) return;
  stopTimer();
  state.quizSubmitted = false;
  setBusy(true, "Generez întrebările și mixez cu cele din istoric...");

  try {
    const quizType = els.quizType.value;
    const isExam = quizType === "exam";
    const totalTarget = isExam ? 9 : Number(els.questionCount.value);

    // Pull questions from the weak pool
    const poolValues = Object.values(state.pool)
      .sort((a, b) => a.consecutiveCorrect - b.consecutiveCorrect);

    const maxInject = isExam
      ? Math.min(2, poolValues.length)
      : els.focusMode.value === "weak"
        ? Math.min(Math.floor(totalTarget * 0.5), poolValues.length)
        : Math.min(Math.floor(totalTarget * 0.2), poolValues.length);

    const toInject = poolValues.slice(0, maxInject).map((p) => ({
      ...p.question,
      id: p.question.id + "-rep",
    }));

    const countNeeded = totalTarget - toInject.length;
    const weakTopics = poolValues.map((p) => p.question.topic).slice(0, 5);

    let freshQuestions = [];
    if (countNeeded > 0) {
      const data = await postJson("/api/generate", {
        documents: state.documents,
        count: countNeeded,
        mode: isExam ? "exam" : els.focusMode.value,
        weakTopics,
      });
      freshQuestions = data.questions || [];
      els.sourceMode.textContent = data.source || "Local";
    }

    // Merge and shuffle
    state.questions = shuffleArray([...toInject, ...freshQuestions]);
    state.answers.clear();
    state.checked.clear();

    els.sessionTitle.textContent = isExam ? "Examen — 9 întrebări" : "Quiz antrenament";
    setStatus(
      `${state.questions.length} întrebări pregătite` +
      (toInject.length ? ` (inclusiv ${toInject.length} din istoric).` : ".")
    );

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
    setStatus(`Eroare: ${e.message}`);
  } finally {
    setBusy(false);
    renderStats();
  }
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
  const weakPoolSize = Object.keys(state.pool).length;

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
    els.questionList.innerHTML = `<div class="empty-state"><h3>Quiz-ul tău va apărea aici</h3><p>Tipuri incluse: grilă cu punctaj parțial, grilă all-or-nothing, răspuns scurt, eseu, cod și combinații. Include și întrebări de tipul „Care NU sunt caracteristicile lui X?".</p></div>`;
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
  const isRepeated = q.id.endsWith("-rep");
  const typeClass = getTypeClass(q.type, q.isNegative);

  return `
    <div class="question-head">
      <div class="question-meta">
        <span class="pill">${index + 1}</span>
        <span class="pill ${typeClass}">${typeLabel(q.type)}</span>
        ${q.isNegative ? `<span class="pill type-negative">Negativă</span>` : ""}
        ${isRepeated ? `<span class="pill weak-pill">Din istoric greșeli</span>` : `<span class="pill">${esc(q.topic)}</span>`}
      </div>
      <span class="points-badge">${q.points}p</span>
    </div>
    <div class="prompt">${esc(q.prompt)}</div>
    ${buildAnswerArea(q)}
    <div class="card-actions">
      <button class="primary-btn inline" type="button" data-check>Verifică</button>
      <button class="ghost-btn" type="button" data-show>Arată model</button>
    </div>
    ${feedback
      ? `<div class="feedback ${feedback.correct ? "good" : "bad"}" data-feedback>${formatFeedback(q, feedback)}</div>`
      : `<div class="feedback hidden" data-feedback></div>`
    }
  `;
}

function buildAnswerArea(q) {
  if (q.type === "short_answer") {
    return `<input type="text" class="short-input" placeholder="Scrie răspunsul..." data-answer-input>`;
  }

  if (q.options?.length && q.type === "combo") {
    return `
      <div class="options">${q.options.map((o) => `
        <label class="option">
          <input type="checkbox" name="${q.id}" value="${escAttr(o.id)}">
          <span>${esc(o.text)}</span>
        </label>`).join("")}
      </div>
      <textarea class="answer-box" placeholder="Justifică alegerea..." data-answer-text></textarea>
    `;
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
    return `<textarea class="answer-box code-like" placeholder="Scrie codul aici..." data-answer-text></textarea>`;
  }

  // essay / fallback
  return `<textarea class="answer-box" placeholder="Scrie răspunsul tău..." data-answer-text></textarea>`;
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
  updatePool(q, result);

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

    // All-or-nothing
    if (q.type.includes("all_or_nothing") || q.type === "combo") {
      return {
        correct: allRight,
        score: allRight ? q.points : 0,
        message: allRight ? "Corect! Toate variantele selectate sunt corecte." : "Greșit. La acest tip se punctează doar răspunsul perfect.",
      };
    }

    // Partial credit: any wrong selection = 0
    if (wrongSel.length > 0) {
      return {
        correct: false,
        score: 0,
        message: `Greșit — ai selectat ${wrongSel.length} opțiune(i) incorectă(e). Orice selecție greșită anulează punctajul.`,
      };
    }

    // Partial credit: only correct selected (maybe not all)
    const score = (rightSel.length / Math.max(correctIds.length, 1)) * q.points;
    const isPartial = rightSel.length < correctIds.length;
    return {
      correct: !isPartial,
      score: Math.round(score * 10) / 10,
      message: isPartial
        ? `Punctaj parțial: ai selectat ${rightSel.length} din ${correctIds.length} răspunsuri corecte.`
        : "Corect! Toate variantele selectate sunt corecte.",
    };
  }

  // Short answer
  if (q.type === "short_answer") {
    const userAnswer = answer.text.toLowerCase().trim();
    const isCorrect = q.correctAnswers.some((ca) => ca.toLowerCase().trim() === userAnswer);
    return {
      correct: isCorrect,
      score: isCorrect ? q.points : 0,
      message: isCorrect
        ? "Corect!"
        : `Greșit. Răspunsul așteptat: ${q.correctAnswers[0]}.`,
    };
  }

  // Essay / Code — mark as "needs review" if they wrote something substantial
  const minLength = q.type === "code" ? 15 : 30;
  const wrote = answer.text.length >= minLength;
  return {
    correct: wrote, // Generous — user self-evaluates with sample answer
    score: wrote ? q.points : 0,
    message: wrote
      ? "Răspuns înregistrat. Compară cu modelul de mai jos."
      : `Răspunsul este prea scurt (minim ${minLength} caractere).`,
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

  let html = `<strong>Model de răspuns</strong>`;

  // Show correct options
  if (q.options?.length) {
    const correctOpts = q.options.filter((o) => o.correct);
    html += `<br><span>Variante corecte: ${correctOpts.map((o) => esc(o.text)).join("; ")}</span>`;
    highlightOptions(card, q, []);
  }

  // Short answer
  if (q.correctAnswers?.length) {
    html += `<br><span>Răspunsuri acceptate: ${q.correctAnswers.join(", ")}</span>`;
  }

  // Sample answer
  if (q.sampleAnswer) {
    html += `<br><small><strong>Exemplu:</strong> ${esc(q.sampleAnswer)}</small>`;
  }

  // Rubric
  if (q.rubric?.length) {
    html += `<br><small><strong>Criterii:</strong> ${q.rubric.map((r) => esc(r)).join(" • ")}</small>`;
  }

  // Explanation
  if (q.explanation) {
    html += `<br><small>${esc(q.explanation)}</small>`;
  }

  feedbackEl.className = "feedback";
  feedbackEl.innerHTML = html;
}

/* ─── Spaced Repetition Pool ─── */
function updatePool(question, result) {
  const originalId = question.id.replace(/-rep$/, "");
  const qToSave = { ...question, id: originalId };

  if (!result.correct) {
    // Wrong answer: add to pool or reset consecutive count
    if (!state.pool[originalId]) {
      state.pool[originalId] = { question: qToSave, consecutiveCorrect: 0 };
    } else {
      state.pool[originalId].consecutiveCorrect = 0;
    }
  } else {
    // Correct answer
    if (state.pool[originalId]) {
      state.pool[originalId].consecutiveCorrect += 1;
      // Remove after 2 consecutive correct
      if (state.pool[originalId].consecutiveCorrect >= 2) {
        delete state.pool[originalId];
      }
    }
    // If not in pool and correct, don't add it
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
  setStatus("Istoricul punctelor slabe a fost șters.");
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
  els.questionTotal.textContent = state.questions.length;
  els.answeredCount.textContent = answered;
  els.weakCount.textContent = Object.keys(state.pool).length;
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
  els.generateBtn.disabled = busy || !state.documents.length;
  if (msg) setStatus(msg);
}

function setStatus(msg) { els.status.textContent = msg; }

function typeLabel(type) {
  const labels = {
    multiple_choice_partial: "Grilă parțial",
    multiple_choice_all_or_nothing: "Grilă all-or-nothing",
    short_answer: "Răspuns scurt",
    essay: "Eseu",
    code: "Cod",
    combo: "Combo",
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
    combo: "type-combo",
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

/* ─── Network ─── */
async function postForm(url, body) {
  const res = await fetch(url, { method: "POST", body });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || "Eroare de server.");
  }
  return res.json();
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || "Eroare la generare.");
  }
  return res.json();
}