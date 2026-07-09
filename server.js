import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pdfParse = require("pdf-parse");

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.env.PORT || 5173);
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4o-mini";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

/* ─── HTTP Server ─── */
const server = createServer(async (req, res) => {
  try {
    if (req.method === "POST" && req.url === "/api/extract") {
      const files = await readMultipartFiles(req);
      const documents = [];
      for (const file of files) {
        documents.push(await extractDocumentText(file));
      }
      sendJson(res, {
        documents,
        totalCharacters: documents.reduce((s, d) => s + d.text.length, 0),
      });
      return;
    }

    if (req.method === "POST" && req.url === "/api/generate") {
      const body = await readJson(req);
      const questions = await generateQuestions(body);
      const source = process.env.GEMINI_API_KEY ? "Gemini AI" : (process.env.OPENAI_API_KEY ? "OpenAI" : "Local");
      sendJson(res, { questions, source });
      return;
    }

    if (req.method === "GET") {
      await serveStatic(req, res);
      return;
    }

    sendJson(res, { error: "Metoda nu este suportată." }, 405);
  } catch (error) {
    console.error(error);
    sendJson(res, { error: error.message || "Eroare de server." }, 500);
  }
});

server.listen(PORT, () => {
  console.log(`PDF Quiz Trainer → http://localhost:${PORT}`);
});

/* ─── Static File Server ─── */
async function serveStatic(req, res) {
  const requested = req.url === "/" ? "/index.html" : decodeURIComponent(req.url.split("?")[0]);
  const safePath = normalize(requested).replace(/^(\.\.[/\\])+/, "");
  const filePath = join(__dirname, safePath);
  try {
    const data = await readFile(filePath);
    res.writeHead(200, { "Content-Type": MIME[extname(filePath)] || "application/octet-stream" });
    res.end(data);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
  }
}

function sendJson(res, data, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

/* ─── Multipart Parser ─── */
async function readMultipartFiles(req) {
  const ct = req.headers["content-type"] || "";
  const boundary = ct.match(/boundary=(?:"([^"]+)"|([^;]+))/)?.[1] ||
                    ct.match(/boundary=(?:"([^"]+)"|([^;]+))/)?.[2];
  if (!boundary) throw new Error("Nu am găsit boundary-ul formularului.");

  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const buffer = Buffer.concat(chunks);
  const marker = Buffer.from(`--${boundary}`);
  const files = [];
  let start = buffer.indexOf(marker);

  while (start !== -1) {
    const next = buffer.indexOf(marker, start + marker.length);
    if (next === -1) break;
    const part = buffer.subarray(start + marker.length + 2, next - 2);
    const headerEnd = part.indexOf(Buffer.from("\r\n\r\n"));
    if (headerEnd > -1) {
      const headers = part.subarray(0, headerEnd).toString("utf8");
      const filename = headers.match(/filename="([^"]+)"/)?.[1];
      if (filename) files.push({ filename, data: part.subarray(headerEnd + 4) });
    }
    start = next;
  }

  if (!files.length) throw new Error("Nu am primit niciun PDF.");
  return files;
}

/* ─── Document Text Extraction ─── */
async function extractDocumentText(file) {
  const ext = (file.filename.match(/\.([^.]+)$/)?.[1] || "").toLowerCase();
  console.log(`Parsez: ${file.filename} (${file.data.length} bytes, ext: .${ext})`);

  // Markdown and plain text — just read as UTF-8
  if (ext === "md" || ext === "markdown" || ext === "txt") {
    const text = file.data.toString("utf8").replace(/\r\n/g, "\n").trim();
    console.log(`Text din ${file.filename}: ${text.length} caractere`);
    if (!text || text.length < 10) {
      throw new Error(`Fișierul ${file.filename} este gol sau prea scurt.`);
    }
    return { name: file.filename, text, extraction: "text" };
  }

  // PDF — use pdf-parse
  try {
    const data = await pdfParse(file.data);
    const text = data.text.replace(/\s+/g, " ").trim();
    console.log(`Text extras din ${file.filename}: ${text.length} caractere`);
    if (!text || text.length < 10) {
      throw new Error(`Text insuficient extras din ${file.filename} (${text.length} caractere). PDF-ul poate fi scanat.`);
    }
    return { name: file.filename, text, extraction: "text" };
  } catch (err) {
    console.error(`Eroare reală la ${file.filename}:`, err.message);
    throw new Error(`Eroare la parsarea ${file.filename}: ${err.message}`);
  }
}

/* ─── Question Generation Router ─── */
async function generateQuestions({ documents = [], count = 20, mode = "balanced", weakTopics = [] }) {
  if (mode === "exam") count = 9;
  const text = documents.map((d) => `Sursa: ${d.name}\n${d.text}`).join("\n\n").slice(0, 55000);
  if (!text.trim()) throw new Error("Textul extras este gol.");

  if (process.env.GEMINI_API_KEY) {
    try {
      return await generateWithGemini({ text, count, mode, weakTopics });
    } catch (e) {
      console.warn("Gemini generation failed, falling back to local:", e.message);
    }
  } else if (process.env.OPENAI_API_KEY) {
    try {
      return await generateWithOpenAI({ text, count, mode, weakTopics });
    } catch (e) {
      console.warn("AI generation failed, falling back to local:", e.message);
    }
  }

  return generateLocally({ documents, count, mode, weakTopics });
}

/* ─── Gemini Generation ─── */
async function generateWithGemini({ text, count, mode, weakTopics }) {
  const prompt = `Creează ${count} întrebări de examen în română din materialul de mai jos.
Include tipurile: multiple_choice_partial, multiple_choice_all_or_nothing, short_answer, essay, code, combo.
Include OBLIGATORIU și întrebări negative de tipul "Care NU sunt caracteristici pentru X?". La acestea, opțiunile marcate cu "correct: true" TREBUIE să fie afirmațiile FALSE/GREȘITE conform textului (deoarece răspund corect la cerința negativă).
Modul cerut: ${mode}. Dacă modul este "exam", generează exact 9 întrebări mai complexe.
Zone slabe precedente: ${weakTopics.join(", ") || "niciuna"}. Include 1-2 întrebări pe aceste teme dacă există.
Răspunde DOAR JSON valid, array de obiecte cu: id, type, topic, source, prompt, options, correctAnswers, sampleAnswer, rubric, explanation, points, isNegative.
La grile, options este array de {id,text,correct}. La răspuns scurt, correctAnswers are variante acceptate ca stringuri.

Material:
${text}`;

  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${process.env.GEMINI_API_KEY}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      systemInstruction: { parts: [{ text: "Ești un profesor exigent care creează quiz-uri JSON." }] },
      generationConfig: {
        temperature: 0.35,
        responseMimeType: "application/json"
      }
    }),
  });

  if (!response.ok) throw new Error(`Gemini a răspuns cu ${response.status}`);
  const data = await response.json();
  const json = (data.candidates?.[0]?.content?.parts?.[0]?.text || "[]").trim();
  return normalizeQuestions(JSON.parse(json));
}

/* ─── OpenAI Generation ─── */
async function generateWithOpenAI({ text, count, mode, weakTopics }) {
  const prompt = `Creează ${count} întrebări de examen în română din materialul de mai jos.
Include tipurile: multiple_choice_partial, multiple_choice_all_or_nothing, short_answer, essay, code, combo.
Include OBLIGATORIU și întrebări negative de tipul "Care NU sunt caracteristici pentru X?". La acestea, opțiunile marcate cu "correct: true" TREBUIE să fie afirmațiile FALSE/GREȘITE conform textului (deoarece răspund corect la cerința negativă).
Modul cerut: ${mode}. Dacă modul este "exam", generează exact 9 întrebări mai complexe.
Zone slabe precedente: ${weakTopics.join(", ") || "niciuna"}. Include 1-2 întrebări pe aceste teme dacă există.
Răspunde DOAR JSON valid, array de obiecte cu: id, type, topic, source, prompt, options, correctAnswers, sampleAnswer, rubric, explanation, points, isNegative.
La grile, options este array de {id,text,correct}. La răspuns scurt, correctAnswers are variante acceptate ca stringuri.`;

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      temperature: 0.35,
      messages: [
        { role: "system", content: "Ești un profesor exigent care creează quiz-uri JSON." },
        { role: "user", content: `${prompt}\n\nMaterial:\n${text}` },
      ],
    }),
  });

  if (!response.ok) throw new Error(`OpenAI ${response.status}`);
  const data = await response.json();
  const json = (data.choices?.[0]?.message?.content || "[]")
    .replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
  return normalizeQuestions(JSON.parse(json));
}

/* ════════════════════════════════════════════════════════
   LOCAL QUESTION GENERATOR (no AI)
   ════════════════════════════════════════════════════════ */

function generateLocally({ documents, count, mode, weakTopics }) {
  const fullText = documents.map((d) => d.text).join("\n\n");
  const chunks = splitIntoChunks(fullText);
  const allTerms = extractAllKeyTerms(chunks);
  const definitions = extractDefinitions(chunks);
  const lists = extractLists(chunks);
  const targetCount = mode === "exam" ? 9 : Math.max(6, count);
  const sourceName = documents[0]?.name || "material";

  // Distribute question types
  const typeDistribution = distributeTypes(targetCount);
  const questions = [];
  let usedPrompts = new Set();

  for (let i = 0; i < targetCount; i++) {
    const type = typeDistribution[i];
    const chunkIdx = i % chunks.length;
    const chunk = chunks[chunkIdx];

    let q = null;
    try {
      switch (type) {
        case "multiple_choice_partial":
          q = buildMCQ(chunk, chunks, allTerms, definitions, lists, false, false);
          break;
        case "multiple_choice_all_or_nothing":
          q = buildMCQ(chunk, chunks, allTerms, definitions, lists, true, false);
          break;
        case "negative":
          q = buildMCQ(chunk, chunks, allTerms, definitions, lists, false, true);
          break;
        case "short_answer":
          q = buildShortAnswer(chunk, definitions, allTerms);
          break;
        case "essay":
          q = buildEssay(chunk, allTerms);
          break;
        case "code":
          q = buildCodeQuestion(chunk, allTerms);
          break;
        case "combo":
          q = buildCombo(chunk, chunks, allTerms, definitions, lists);
          break;
      }
    } catch { /* fall through to fallback */ }

    // Fallback if builder returned null or threw
    if (!q || usedPrompts.has(q.prompt)) {
      q = buildEssayFallback(chunk, allTerms, i);
    }

    q.id = `q-${Date.now()}-${i}`;
    q.source = sourceName;
    q.topic = q.topic || extractChunkTopic(chunk, allTerms);
    usedPrompts.add(q.prompt);
    questions.push(q);
  }

  return normalizeQuestions(questions);
}

/* ─── Text Splitting ─── */
function splitIntoChunks(text) {
  // Split by paragraph breaks, then merge very short ones
  const raw = text.split(/\n{2,}|\r\n{2,}/).map((s) => s.replace(/\s+/g, " ").trim()).filter((s) => s.length > 30);
  if (raw.length === 0) {
    // Fallback: split by sentences
    return splitSentences(text).map((s) => s.trim()).filter((s) => s.length > 30);
  }

  const merged = [];
  let buffer = "";
  for (const p of raw) {
    buffer += (buffer ? " " : "") + p;
    if (buffer.length > 150) {
      merged.push(buffer);
      buffer = "";
    }
  }
  if (buffer.length > 30) merged.push(buffer);
  return merged.length ? merged : raw;
}

function splitSentences(text) {
  return (text.match(/[^.!?\n]+[.!?\n]+/g) || [text])
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => s.length > 25);
}

/* ─── Term Extraction ─── */
function extractAllKeyTerms(chunks) {
  const freq = {};
  const allText = chunks.join(" ");

  // Multi-word capitalized phrases
  const caps = allText.match(/\b[A-ZĂÂÎȘȚ][a-zăâîșț]+(?:\s+[A-ZĂÂÎȘȚ][a-zăâîșț]+){0,3}\b/g) || [];
  caps.forEach((t) => { freq[t] = (freq[t] || 0) + 1; });

  // Words after definition patterns
  const defPats = allText.match(/(?:este|sunt|reprezintă|definește|se\s+numește|înseamnă)\s+([^.,:;]{3,40})/gi) || [];
  defPats.forEach((m) => {
    const term = m.replace(/^(este|sunt|reprezintă|definește|se\s+numește|înseamnă)\s+/i, "").trim();
    if (term.length > 2) freq[term] = (freq[term] || 0) + 3;
  });

  // Sort by frequency
  return Object.entries(freq)
    .filter(([t]) => t.length > 2 && !stopWords.has(t.toLowerCase()))
    .sort((a, b) => b[1] - a[1])
    .map(([t]) => t);
}

const stopWords = new Set([
  "care", "este", "sunt", "pentru", "prin", "din", "sau", "mai", "poate", "avea",
  "fost", "fie", "fiind", "cele", "cum", "ale", "lor", "doar", "daca", "atunci",
  "acest", "aceasta", "aceste", "astfel", "foarte", "fiecare", "despre", "între",
  "the", "and", "for", "that", "with", "this", "from", "not", "are", "but",
  "have", "has", "can", "will", "all", "also", "which", "their", "when", "where",
]);

/* ─── Definition Extraction ─── */
function extractDefinitions(chunks) {
  const defs = [];
  const pat = /([A-ZĂÂÎȘȚa-zăâîșț][\w\s]{2,30}?)\s+(?:este|reprezintă|se\s+definește\s+ca|înseamnă|se\s+numește)\s+([^.]{10,120})\./gi;

  for (const chunk of chunks) {
    let m;
    while ((m = pat.exec(chunk)) !== null) {
      const term = m[1].trim();
      const definition = m[2].trim();
      if (term.length > 2 && definition.length > 8) {
        defs.push({ term, definition, chunk });
      }
    }
  }
  return defs;
}

/* ─── List Extraction ─── */
function extractLists(chunks) {
  const lists = [];
  for (const chunk of chunks) {
    // Numbered items: 1. xxx 2. xxx  or  a) xxx b) xxx
    const numbered = chunk.match(/(?:^|\s)(?:\d+[.)]\s+|[a-z][.)]\s+)([^.;\n]{5,80})/gi);
    if (numbered && numbered.length >= 3) {
      const items = numbered.map((n) => n.replace(/^\s*(?:\d+[.)]\s*|[a-z][.)]\s*)/i, "").trim()).filter((s) => s.length > 3);
      if (items.length >= 3) {
        // Try to find a header before the list
        const headerMatch = chunk.match(/([^.!?\n]{8,60})(?:\s*:|\s*(?=\d+[.)]))/);
        lists.push({
          header: headerMatch ? headerMatch[1].trim() : items[0].split(" ").slice(0, 3).join(" "),
          items,
          chunk,
        });
      }
    }

    // Dash or bullet lists
    const bulleted = chunk.match(/[-–•]\s+([^.;\n]{5,80})/g);
    if (bulleted && bulleted.length >= 3) {
      const items = bulleted.map((b) => b.replace(/^[-–•]\s+/, "").trim()).filter((s) => s.length > 3);
      if (items.length >= 3) {
        const headerMatch = chunk.match(/([^.!?\n]{8,60})(?:\s*:|\s*(?=[-–•]))/);
        lists.push({
          header: headerMatch ? headerMatch[1].trim() : "conceptul",
          items,
          chunk,
        });
      }
    }

    // Comma-separated enumerations after a colon
    const enumMatch = chunk.match(/([^.!?\n]{8,60}):\s*([^.]{15,200})/);
    if (enumMatch) {
      const items = enumMatch[2].split(/,\s*|;\s*/).map((s) => s.trim()).filter((s) => s.length > 2);
      if (items.length >= 3) {
        lists.push({
          header: enumMatch[1].trim(),
          items,
          chunk,
        });
      }
    }
  }
  return lists;
}

/* ─── Question Builders ─── */

function buildMCQ(chunk, allChunks, allTerms, definitions, lists, allOrNothing, isNegative) {
  // Strategy 1: Use a list if available
  const relevantList = lists.find((l) => chunk.includes(l.items[0]) || l.chunk === chunk);
  if (relevantList && relevantList.items.length >= 3) {
    return buildMCQFromList(relevantList, allChunks, allTerms, lists, allOrNothing, isNegative);
  }

  // Strategy 2: Build from key sentences in the chunk
  return buildMCQFromChunk(chunk, allChunks, allTerms, allOrNothing, isNegative);
}

function buildMCQFromList(list, allChunks, allTerms, allLists, allOrNothing, isNegative) {
  const topic = list.header;
  const correctItems = list.items.slice(0, 4);

  // Get distractors from other lists or terms
  const otherItems = allLists
    .filter((l) => l !== list)
    .flatMap((l) => l.items)
    .filter((item) => !correctItems.includes(item));
  const distractors = shuffleArray(otherItems).slice(0, 2);

  // If not enough distractors, invent plausible ones
  while (distractors.length < 2) {
    const term = allTerms[Math.floor(Math.random() * Math.min(allTerms.length, 20))];
    if (term && !correctItems.includes(term) && !distractors.includes(term)) {
      distractors.push(term);
    } else {
      distractors.push(`Caracteristică fictivă ${distractors.length + 1}`);
    }
  }

  // Select which correct items to include (2-3)
  const selectedCorrect = shuffleArray(correctItems).slice(0, Math.min(3, correctItems.length));
  const selectedDistractors = distractors.slice(0, 2);

  if (isNegative) {
    // For negative questions: distractors become "correct" (they are NOT characteristics)
    // and real characteristics become "wrong" (they ARE characteristics, so selecting them is incorrect)
    const options = shuffleArray([
      ...selectedDistractors.map((t, i) => ({ id: `d${i}`, text: t, correct: true })),
      ...selectedCorrect.map((t, i) => ({ id: `c${i}`, text: t, correct: false })),
    ]);

    return {
      type: allOrNothing ? "multiple_choice_all_or_nothing" : "multiple_choice_partial",
      isNegative: true,
      topic,
      prompt: `Care dintre următoarele NU sunt caracteristici ale: „${topic}"?`,
      options,
      explanation: `Caracteristicile reale sunt: ${correctItems.join(", ")}. Elementele care NU aparțin acestui concept sunt cele corecte de selectat.`,
      points: allOrNothing ? 4 : 3,
    };
  }

  const options = shuffleArray([
    ...selectedCorrect.map((t, i) => ({ id: `c${i}`, text: t, correct: true })),
    ...selectedDistractors.map((t, i) => ({ id: `d${i}`, text: t, correct: false })),
  ]);

  return {
    type: allOrNothing ? "multiple_choice_all_or_nothing" : "multiple_choice_partial",
    isNegative: false,
    topic,
    prompt: `Care dintre următoarele sunt caracteristici ale: „${topic}"?`,
    options,
    explanation: `Răspunsurile corecte: ${selectedCorrect.join(", ")}.`,
    points: allOrNothing ? 4 : 3,
  };
}

function buildMCQFromChunk(chunk, allChunks, allTerms, allOrNothing, isNegative) {
  const sentences = splitSentences(chunk);
  const mainSentence = sentences[0] || chunk.slice(0, 100);
  const topic = extractChunkTopic(chunk, allTerms);

  // Build options from sentences in this chunk vs other chunks
  const correctFragments = sentences.slice(0, 2).map((s) => s.slice(0, 80));
  const otherSentences = allChunks
    .filter((c) => c !== chunk)
    .flatMap((c) => splitSentences(c))
    .map((s) => s.slice(0, 80));
  const distractors = shuffleArray(otherSentences).slice(0, 2);

  while (distractors.length < 2) {
    distractors.push(`Afirmație incorectă despre ${topic}`);
  }

  if (isNegative) {
    const options = shuffleArray([
      ...distractors.map((t, i) => ({ id: `d${i}`, text: t, correct: true })),
      ...correctFragments.map((t, i) => ({ id: `c${i}`, text: t, correct: false })),
    ]);
    return {
      type: allOrNothing ? "multiple_choice_all_or_nothing" : "multiple_choice_partial",
      isNegative: true,
      topic,
      prompt: `Care dintre următoarele afirmații NU sunt adevărate despre „${topic}"?`,
      options,
      explanation: `Afirmațiile adevărate sunt cele din text. Cele selectate ca răspuns corect sunt cele false.`,
      points: allOrNothing ? 4 : 3,
    };
  }

  const options = shuffleArray([
    ...correctFragments.map((t, i) => ({ id: `c${i}`, text: t, correct: true })),
    ...distractors.map((t, i) => ({ id: `d${i}`, text: t, correct: false })),
  ]);

  return {
    type: allOrNothing ? "multiple_choice_all_or_nothing" : "multiple_choice_partial",
    isNegative: false,
    topic,
    prompt: `Care dintre următoarele afirmații despre „${topic}" sunt corecte?`,
    options,
    explanation: `Conform materialului: ${mainSentence}`,
    points: allOrNothing ? 4 : 3,
  };
}

function buildShortAnswer(chunk, definitions, allTerms) {
  // Strategy 1: Use a definition
  const def = definitions.find((d) => chunk.includes(d.term) || chunk.includes(d.definition));
  if (def) {
    return {
      type: "short_answer",
      topic: def.term,
      prompt: `Cum se numește conceptul definit astfel: „${def.definition}"?`,
      correctAnswers: [def.term, def.term.toLowerCase(), def.term.toUpperCase()],
      explanation: `Răspunsul corect este: ${def.term}. ${def.definition}.`,
      points: 2,
    };
  }

  // Strategy 2: Extract a number from the chunk
  const numMatch = chunk.match(/(\d+)\s+(tipuri|categorii|faze|etape|clase|niveluri|puncte|elemente|module|componente|pași)/i);
  if (numMatch) {
    return {
      type: "short_answer",
      topic: numMatch[2],
      prompt: `Câte ${numMatch[2]} sunt menționate în contextul: „${chunk.slice(0, 100)}..."?`,
      correctAnswers: [numMatch[1]],
      explanation: `Conform materialului, sunt ${numMatch[1]} ${numMatch[2]}.`,
      points: 2,
    };
  }

  // Fallback: ask for a key term
  const topic = extractChunkTopic(chunk, allTerms);
  return {
    type: "short_answer",
    topic,
    prompt: `Care este termenul principal descris în: „${chunk.slice(0, 120)}..."?`,
    correctAnswers: [topic, topic.toLowerCase()],
    explanation: `Termenul principal este: ${topic}.`,
    points: 2,
  };
}

function buildEssay(chunk, allTerms) {
  const topic = extractChunkTopic(chunk, allTerms);
  const sentences = splitSentences(chunk);

  return {
    type: "essay",
    topic,
    prompt: `Descrie conceptul de „${topic}" și explică importanța lui, bazându-te pe informațiile din curs.`,
    sampleAnswer: sentences.slice(0, 3).join(" "),
    rubric: [
      "Menționează definiția conceptului",
      "Explică cel puțin 2 caracteristici",
      "Oferă un exemplu sau o aplicație practică",
    ],
    explanation: `Un răspuns complet ar trebui să includă: ${sentences[0] || chunk.slice(0, 100)}`,
    points: 5,
  };
}

function buildCodeQuestion(chunk, allTerms) {
  const topic = extractChunkTopic(chunk, allTerms);
  const hasCodeKeywords = /class|function|method|interface|implement|abstract|extends|public|private|void|return|int|string/i.test(chunk);

  if (hasCodeKeywords) {
    return {
      type: "code",
      topic,
      prompt: `Pe baza descrierii următoare, scrie codul corespunzător:\n„${chunk.slice(0, 200)}..."`,
      sampleAnswer: `// Implementare bazată pe descrierea din material\n// Clasa / funcția pentru ${topic}`,
      rubric: [
        "Codul compilează / rulează corect",
        "Respectă structura descrisă în material",
        "Folosește convenții de cod corecte",
      ],
      explanation: `Implementarea trebuie să reflecte conceptele descrise: ${chunk.slice(0, 120)}`,
      points: 6,
    };
  }

  return {
    type: "code",
    topic,
    prompt: `Scrie un exemplu de cod (pseudocod sau Java/Python) care demonstrează conceptul de „${topic}" descris în material.`,
    sampleAnswer: `// Exemplu de implementare pentru ${topic}\n// Bazat pe descrierea din curs`,
    rubric: [
      "Codul demonstrează conceptul corect",
      "Sintaxa este validă",
      "Include comentarii explicative",
    ],
    explanation: `Un exemplu de cod ar trebui să ilustreze: ${chunk.slice(0, 100)}`,
    points: 5,
  };
}

function buildCombo(chunk, allChunks, allTerms, definitions, lists) {
  const mcqPart = buildMCQ(chunk, allChunks, allTerms, definitions, lists, true, false);
  const topic = mcqPart.topic;

  return {
    type: "combo",
    topic,
    prompt: `${mcqPart.prompt}\n\nDupă ce selectezi răspunsurile, justifică alegerea într-un paragraf scurt.`,
    options: mcqPart.options,
    sampleAnswer: `Justificare: ${mcqPart.explanation}`,
    explanation: mcqPart.explanation,
    points: 5,
  };
}

function buildEssayFallback(chunk, allTerms, index) {
  const topic = extractChunkTopic(chunk, allTerms);
  return {
    type: "essay",
    topic,
    prompt: `Discută validitatea următoarei afirmații și argumentează răspunsul: „${chunk.slice(0, 150)}..."`,
    sampleAnswer: chunk.slice(0, 200),
    explanation: `Conform materialului: ${chunk.slice(0, 120)}`,
    points: 4,
  };
}

/* ─── Question Type Distribution ─── */
function distributeTypes(count) {
  const types = [
    "multiple_choice_partial",
    "multiple_choice_all_or_nothing",
    "negative",
    "short_answer",
    "essay",
    "code",
    "combo",
  ];

  const result = [];

  // Ensure at least one of each type if count allows
  if (count >= types.length) {
    result.push(...types);
  } else {
    // Priority order for small counts
    const priority = ["multiple_choice_partial", "negative", "short_answer", "essay", "multiple_choice_all_or_nothing", "combo", "code"];
    result.push(...priority.slice(0, count));
  }

  // Fill remaining with weighted distribution
  while (result.length < count) {
    const weights = [
      { type: "multiple_choice_partial", w: 25 },
      { type: "multiple_choice_all_or_nothing", w: 15 },
      { type: "negative", w: 15 },
      { type: "short_answer", w: 15 },
      { type: "essay", w: 15 },
      { type: "code", w: 8 },
      { type: "combo", w: 7 },
    ];
    const total = weights.reduce((s, w) => s + w.w, 0);
    let r = Math.random() * total;
    for (const w of weights) {
      r -= w.w;
      if (r <= 0) { result.push(w.type); break; }
    }
  }

  return shuffleArray(result);
}

/* ─── Helpers ─── */
function extractChunkTopic(chunk, allTerms) {
  for (const term of allTerms) {
    if (chunk.includes(term)) return term;
  }
  // Fallback: first few significant words
  const words = chunk.split(/\s+/).filter((w) => w.length > 4 && !stopWords.has(w.toLowerCase()));
  return words.slice(0, 2).join(" ") || "concept";
}

function shuffleArray(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function normalizeQuestions(questions) {
  return questions.map((q, i) => ({
    id: q.id || `q-${Date.now()}-${i}`,
    type: q.type || "essay",
    topic: q.topic || "general",
    source: q.source || "material",
    prompt: q.prompt || "Explică pe scurt conceptul.",
    options: Array.isArray(q.options) ? q.options : [],
    correctAnswers: Array.isArray(q.correctAnswers) ? q.correctAnswers : [],
    sampleAnswer: q.sampleAnswer || "",
    rubric: Array.isArray(q.rubric) ? q.rubric : [],
    explanation: q.explanation || q.sampleAnswer || "",
    points: Number(q.points || 2),
    isNegative: !!q.isNegative,
  }));
}