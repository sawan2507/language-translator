import { useEffect, useMemo, useRef, useState } from "react";

type PillState = "idle" | "listening" | "error";
type TranslationProvider = "google" | "mymemory";

type SpeechRecognitionAlternativeLike = { transcript?: string };
type SpeechRecognitionResultLike = ArrayLike<SpeechRecognitionAlternativeLike> & { isFinal: boolean };
type SpeechRecognitionResultListLike = ArrayLike<SpeechRecognitionResultLike>;

type SpeechRecognitionEventLike = {
  resultIndex: number;
  results: SpeechRecognitionResultListLike;
};

type SpeechRecognitionErrorEventLike = {
  error?: string;
};

type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  lang: string;
  start: () => void;
  stop: () => void;
  onstart: ((event: Event) => void) | null;
  onend: ((event: Event) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
};

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;
type WebSpeechWindow = {
  SpeechRecognition?: SpeechRecognitionCtor;
  webkitSpeechRecognition?: SpeechRecognitionCtor;
};

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function Kbd({ children }: { children: string }) {
  return <span className="kbd">{children}</span>;
}

async function translateViaGoogle(text: string, sourceLang: string, targetLang: string) {
  const url =
    "https://translate.googleapis.com/translate_a/single" +
    `?client=gtx&sl=${encodeURIComponent(sourceLang)}&tl=${encodeURIComponent(targetLang)}` +
    `&dt=t&q=${encodeURIComponent(text)}`;

  const res = await fetch(url, { method: "GET" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data: unknown = await res.json();
  if (!Array.isArray(data) || !Array.isArray(data[0])) throw new Error("Unexpected response");

  return (data[0] as unknown[]).map((part) => (Array.isArray(part) ? String(part[0] ?? "") : "")).join("");
}

type MyMemoryResponse = {
  responseData?: {
    translatedText?: string;
  };
};

async function translateViaMyMemory(text: string, sourceLang: string, targetLang: string) {
  const url =
    "https://api.mymemory.translated.net/get" +
    `?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(sourceLang)}|${encodeURIComponent(targetLang)}`;

  const res = await fetch(url, { method: "GET" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data: MyMemoryResponse = (await res.json()) as MyMemoryResponse;
  const translated = data?.responseData?.translatedText?.trim();
  if (!translated) throw new Error("Unexpected response");
  return translated;
}

export default function App() {
  const SpeechRecognition = useMemo(() => {
    const win = window as unknown as WebSpeechWindow;
    return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
  }, []);

  const isSpeechSupported = Boolean(SpeechRecognition);

  const [pillState, setPillState] = useState<PillState>(isSpeechSupported ? "idle" : "error");
  const [pillText, setPillText] = useState(isSpeechSupported ? "idle" : "unsupported");
  const [statusContent, setStatusContent] = useState<JSX.Element>(() => {
    if (!isSpeechSupported) {
      return (
        <>
          Speech recognition is not available in this browser. Try <Kbd>Chrome</Kbd> or <Kbd>Edge</Kbd>.
        </>
      );
    }
    return (
      <>
        Ready. Press <Kbd>Start Listening</Kbd>.
      </>
    );
  });

  const [speechLang, setSpeechLang] = useState("te-IN");
  const [provider, setProvider] = useState<TranslationProvider>("google");
  const [autoTranslate, setAutoTranslate] = useState(true);

  const [isListening, setIsListening] = useState(false);
  const [teluguText, setTeluguText] = useState("");
  const [hindiText, setHindiText] = useState("");

  const hindiTextAreaRef = useRef<HTMLTextAreaElement | null>(null);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const finalTeluguRef = useRef("");
  const finalHindiRef = useRef("");
  const lastFinalChunkRef = useRef("");
  const lastFinalChunkAtMsRef = useRef(0);
  const translationQueueRef = useRef(Promise.resolve());

  const providerRef = useRef<TranslationProvider>(provider);
  const autoTranslateRef = useRef(autoTranslate);

  useEffect(() => {
    providerRef.current = provider;
  }, [provider]);

  useEffect(() => {
    autoTranslateRef.current = autoTranslate;
  }, [autoTranslate]);

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, []);

  function setPill(state: PillState, text: string) {
    setPillState(state);
    setPillText(text);
  }

  function setStatus(node: JSX.Element) {
    setStatusContent(node);
  }

  async function translateText(text: string, sourceLang: string, targetLang: string) {
    const trimmed = String(text ?? "").trim();
    if (!trimmed) return "";

    if (providerRef.current === "mymemory") return translateViaMyMemory(trimmed, sourceLang, targetLang);
    return translateViaGoogle(trimmed, sourceLang, targetLang);
  }

  function ensureRecognition() {
    if (!SpeechRecognition) return null;
    if (recognitionRef.current) return recognitionRef.current;

    const recognition = new SpeechRecognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      setIsListening(true);
      setPill("listening", "listening");
      setStatus(
        <>
          Listening… Speak in Telugu.
        </>,
      );
    };

    recognition.onend = () => {
      setIsListening(false);
      setPill("idle", "idle");
      setStatus(<>Stopped.</>);
    };

    recognition.onerror = (event) => {
      const details = event?.error ? String(event.error) : "unknown";
      setIsListening(false);
      setPill("error", "error");
      setStatus(
        <>
          Speech recognition error: <Kbd>{details}</Kbd>. Try <Kbd>Chrome</Kbd>/<Kbd>Edge</Kbd> and allow microphone
          permission.
        </>,
      );
    };

    recognition.onresult = (event) => {
      let interim = "";
      let finalChunk = "";

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = (result?.[0]?.transcript ?? "").trim();
        if (!transcript) continue;

        if (result.isFinal) finalChunk += transcript + " ";
        else interim += transcript + " ";
      }

      if (finalChunk) {
        finalChunk = finalChunk.trim();

        const now = Date.now();
        const looksLikeDuplicate =
          finalChunk === lastFinalChunkRef.current && now - lastFinalChunkAtMsRef.current < 1200;

        if (!looksLikeDuplicate) {
          lastFinalChunkRef.current = finalChunk;
          lastFinalChunkAtMsRef.current = now;

          finalTeluguRef.current = (finalTeluguRef.current + " " + finalChunk).trim();
          setTeluguText(finalTeluguRef.current);

          if (autoTranslateRef.current) {
            translationQueueRef.current = translationQueueRef.current
              .then(async () => {
                const translated = await translateText(finalChunk, "te", "hi");
                finalHindiRef.current = (finalHindiRef.current + " " + translated).trim();
                setHindiText(finalHindiRef.current);
              })
              .catch((err) => {
                setStatus(
                  <>
                    Translation failed: <Kbd>{getErrorMessage(err)}</Kbd>. You can still click <Kbd>Translate Now</Kbd>.
                  </>,
                );
              });
          }
        }
      }

      if (interim) {
        const combined = (finalTeluguRef.current + " " + interim.trim()).trim();
        setTeluguText(combined);
      }
    };

    recognitionRef.current = recognition;
    return recognition;
  }

  function onStartListening() {
    const recognition = ensureRecognition();

    if (!recognition) {
      setPill("error", "unsupported");
      setStatus(
        <>
          Your browser does not support the Web Speech API. Try <Kbd>Chrome</Kbd> or <Kbd>Edge</Kbd>.
        </>,
      );
      return;
    }

    if (isListening) return;
    setPill("idle", "starting");
    recognition.lang = speechLang;

    try {
      recognition.start();
    } catch (err) {
      setStatus(
        <>
          Could not start: <Kbd>{getErrorMessage(err)}</Kbd>
        </>,
      );
    }
  }

  function onStopListening() {
    const recognition = recognitionRef.current;
    if (!recognition) return;

    try {
      recognition.stop();
    } catch {
      // ignore
    }
  }

  function onClear() {
    finalTeluguRef.current = "";
    finalHindiRef.current = "";
    lastFinalChunkRef.current = "";
    lastFinalChunkAtMsRef.current = 0;
    translationQueueRef.current = Promise.resolve();
    setTeluguText("");
    setHindiText("");
    setPill(isListening ? "listening" : "idle", isListening ? "listening" : "idle");
    setStatus(<>Cleared. Ready.</>);
  }

  async function onTranslateNow() {
    const source = teluguText.trim();
    if (!source) {
      setStatus(<>Nothing to translate yet.</>);
      return;
    }

    setStatus(<>Translating…</>);
    try {
      const translated = await translateText(source, "te", "hi");
      setHindiText(translated);
      finalHindiRef.current = translated;
      setStatus(<>Translated.</>);
      setPill(isListening ? "listening" : "idle", isListening ? "listening" : "idle");
    } catch (err) {
      setStatus(
        <>
          Translation failed: <Kbd>{getErrorMessage(err)}</Kbd>
        </>,
      );
    }
  }

  async function onCopyHindi() {
    if (!hindiText) return;

    try {
      await navigator.clipboard.writeText(hindiText);
      setStatus(<>Copied Hindi translation to clipboard.</>);
    } catch {
      const textarea = hindiTextAreaRef.current;
      if (!textarea) return;

      textarea.focus();
      textarea.select();
      document.execCommand("copy");
      setStatus(<>Copied Hindi translation.</>);
    }
  }

  return (
    <div className="wrap">
      <header>
        <div className="title">
          <h1>Telugu → Hindi Voice Translator</h1>
          <p>
            Click <strong>Start Listening</strong>, speak in Telugu, and the page will transcribe + translate to Hindi.
            Works best in Chrome/Edge on desktop. Microphone access requires <Kbd>https</Kbd> (or{" "}
            <Kbd>http://localhost</Kbd>).
          </p>
        </div>
        <div className="pill" data-state={pillState} title="Speech recognition status">
          <span className="dot" aria-hidden="true"></span>
          <span>{pillText}</span>
        </div>
      </header>

      <div className="grid">
        <section className="card" aria-label="Telugu transcription">
          <header>
            <h2>Telugu (speech → text)</h2>
            <span className="hint">You can edit this text manually too.</span>
          </header>
          <div className="body">
            <textarea
              value={teluguText}
              placeholder="Your Telugu transcript will appear here…"
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              onChange={(event) => {
                const value = event.target.value;
                setTeluguText(value);
                finalTeluguRef.current = value;
              }}
            />
            <div className="controls">
              <div className="left">
                <button className="primary" type="button" onClick={onStartListening} disabled={!isSpeechSupported || isListening}>
                  Start Listening
                </button>
                <button type="button" onClick={onStopListening} disabled={!isListening}>
                  Stop
                </button>
                <button className="danger" type="button" onClick={onClear}>
                  Clear
                </button>
              </div>
              <div className="right row">
                <span className="label">Speech language</span>
                <select value={speechLang} aria-label="Speech language" onChange={(e) => setSpeechLang(e.target.value)}>
                  <option value="te-IN">Telugu (te-IN)</option>
                  <option value="te">Telugu (te)</option>
                  <option value="en-IN">English (en-IN)</option>
                  <option value="hi-IN">Hindi (hi-IN)</option>
                </select>
              </div>
            </div>
          </div>
        </section>

        <section className="card" aria-label="Hindi translation">
          <header>
            <h2>Hindi (translation)</h2>
            <span className="hint">Auto-translates final speech chunks.</span>
          </header>
          <div className="body">
            <textarea
              ref={hindiTextAreaRef}
              value={hindiText}
              placeholder="Hindi translation will appear here…"
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              readOnly
            />
            <div className="controls">
              <div className="left">
                <button type="button" onClick={onTranslateNow}>
                  Translate Now
                </button>
                <button type="button" onClick={onCopyHindi} disabled={!hindiText}>
                  Copy Hindi
                </button>
              </div>
              <div className="right row">
                <label className="row" style={{ gap: 8 }}>
                  <input
                    type="checkbox"
                    checked={autoTranslate}
                    onChange={(event) => setAutoTranslate(event.target.checked)}
                  />
                  <span className="label">Auto translate</span>
                </label>
                <span className="label">Provider</span>
                <select
                  value={provider}
                  aria-label="Translation provider"
                  onChange={(event) => setProvider(event.target.value as TranslationProvider)}
                >
                  <option value="google">Google (no key)</option>
                  <option value="mymemory">MyMemory (no key)</option>
                </select>
              </div>
            </div>
          </div>
        </section>
      </div>

      <div className="status" role="status" aria-live="polite">
        <strong>Status:</strong> {statusContent}
        <div className="small" style={{ marginTop: 8 }}>
          Tip: if speech recognition shows Roman letters or wrong words, change <Kbd>Speech language</Kbd> to{" "}
          <Kbd>te-IN</Kbd> and try again.
        </div>
      </div>
    </div>
  );
}

