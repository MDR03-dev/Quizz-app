# PDF Quiz Trainer

Aplicatie web locala care citeste mai multe PDF-uri si genereaza quiz-uri din material.

## Pornire

```powershell
npm start
```

Deschide apoi:

```text
http://localhost:5173
```

## Generare AI

Fara cheie API, aplicatia porneste in mod demo ca sa poti testa fluxul. Pentru intrebari bune si OCR pe PDF-uri scanate, porneste serverul asa:

```powershell
$env:OPENAI_API_KEY="cheia-ta"
npm start
```

Optional poti schimba modelul:

```powershell
$env:OPENAI_MODEL="gpt-4o-mini"
```

## PDF-uri scanate

Aplicatia incearca intai textul normal din PDF. Daca documentul pare scanat, randarea paginilor este facuta cu Poppler, apoi OCR-ul se face prin:

- `OPENAI_API_KEY`, folosind modelul setat in `OPENAI_MODEL`
- sau Tesseract OCR, daca ai `tesseract` disponibil in sistem

Pentru documente mari, OCR-ul proceseaza implicit primele 12 pagini. Poti schimba limita:

```powershell
$env:OCR_MAX_PAGES="25"
```

## Ce retine

Progresul si zonele unde gresesti sunt pastrate local in browser, in `localStorage`.
