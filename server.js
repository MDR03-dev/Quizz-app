import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.env.PORT || 5173);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

/* ─── HTTP Server ─── */
const server = createServer(async (req, res) => {
  try {
    if (req.method === "POST" && req.url === "/api/parse-bank") {
      const files = await readMultipartFiles(req);
      const text = files.map(f => f.data.toString("utf8")).join("\n\n---\n\n");
      const bank = parseMarkdownBank(text);
      
      sendJson(res, {
        bank,
        totalQuestions: bank.length,
      });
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
  console.log(`PDF Quiz Trainer (Markdown Bank Mode) → http://localhost:${PORT}`);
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

  if (!files.length) throw new Error("Nu am primit niciun fișier.");
  return files;
}

/* ─── Custom Markdown Question Bank Parser ─── */
function parseMarkdownBank(text) {
  // Split the file by `---` alone on a line
  const rawBlocks = text.split(/^---$/m);
  const questions = [];

  for (const block of rawBlocks) {
    const trimmed = block.trim();
    if (trimmed.length < 10) continue; // Skip empty blocks or malformed parts

    const lines = trimmed.split(/\r?\n/);
    const q = { options: [], rubric: [], correctAnswers: [] };
    let currentKey = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmedLine = line.trim();
      
      if (!trimmedLine) continue;

      // Detect "key: value"
      const keyMatch = line.match(/^([a-z0-9_-]+):\s*(.*)$/i);
      if (keyMatch) {
        currentKey = keyMatch[1].toLowerCase();
        const val = keyMatch[2].trim();

        if (currentKey === 'options' || currentKey === 'rubric') {
          // It's a list, we'll populate it on subsequent lines
          continue;
        }

        if (currentKey === 'answer') {
          // Handle JSON array `["a", "b"]` or raw string
          if (val.startsWith('[')) {
            try {
              q.correctAnswers = JSON.parse(val);
            } catch {
              q.correctAnswers = [val];
            }
          } else {
            q.correctAnswers = [val];
          }
          continue;
        }

        q[currentKey] = val;
      } else if (currentKey === 'options' && trimmedLine.startsWith('-')) {
        // Parse options like `- "[correct] text"`
        const optMatch = trimmedLine.match(/^-\s*"?\[(correct|wrong)\]\s*(.*?)"?$/i);
        if (optMatch) {
          q.options.push({
            id: `opt-${q.options.length}`,
            text: optMatch[2].trim(),
            correct: optMatch[1].toLowerCase() === 'correct'
          });
        }
      } else if (currentKey === 'rubric' && trimmedLine.startsWith('-')) {
        // Parse rubric items
        const textMatch = trimmedLine.match(/^-\s*"?([^"]+)"?$/);
        if (textMatch) {
          q.rubric.push(textMatch[1].trim());
        }
      } else if (currentKey) {
        // Multi-line continuation for text fields (like question, explanation)
        if (typeof q[currentKey] === 'string') {
          q[currentKey] += '\n' + trimmedLine;
        }
      }
    }

    // Map internal types to frontend types for rendering consistency
    if (q.id && q.type) {
      q.points = Number(q.points) || 1;
      
      // Normalize type names
      if (q.type === 'mc-partial') q.type = 'multiple_choice_partial';
      if (q.type === 'mc-all-or-nothing') q.type = 'multiple_choice_all_or_nothing';
      if (q.type === 'not-characteristic') {
        q.type = 'multiple_choice_all_or_nothing';
        q.isNegative = true;
      }
      if (q.type === 'short-answer') q.type = 'short_answer';

      // Provide defaults
      q.topic = q.topic || `Capitolul ${q.chapter || '?'}`;
      q.prompt = q.question || "Întrebare fără text.";

      questions.push(q);
    }
  }

  return questions;
}