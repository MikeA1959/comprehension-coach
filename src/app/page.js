'use client';

import { useEffect, useRef, useState } from 'react';

const MAX_ATTEMPTS = 3;
const FAREWELL_TEXT = 'Thanks for training with me. Hope I helped you!';
// 1 minute while we validate the trial flow - bump to 300 (5 minutes) for production.
const TRIAL_DURATION_SECONDS = 60;

function formatTrialTime(seconds) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function CortexiumLogo({ size = 26 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="cxGrad" x1="2" y1="2" x2="30" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#a855f7" />
          <stop offset="50%" stopColor="#ec4899" />
          <stop offset="100%" stopColor="#f97316" />
        </linearGradient>
      </defs>
      <circle cx="16" cy="16" r="15" fill="url(#cxGrad)" opacity="0.15" />
      <circle cx="10" cy="11" r="3.2" fill="url(#cxGrad)" />
      <circle cx="22" cy="11" r="3.2" fill="url(#cxGrad)" />
      <circle cx="16" cy="22" r="3.2" fill="url(#cxGrad)" />
      <circle cx="16" cy="16" r="2.2" fill="url(#cxGrad)" />
      <path
        d="M10 11L16 16M22 11L16 16M16 16L16 22"
        stroke="url(#cxGrad)"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

export default function Home() {
  const [topic, setTopic] = useState('');
  const [mode, setMode] = useState('rehearsal'); // rehearsal | quiz
  const [level, setLevel] = useState(1);
  const [streak, setStreak] = useState(0);
  const [attemptCount, setAttemptCount] = useState(0);
  const [chunks, setChunks] = useState([]);
  const [chunkIndex, setChunkIndex] = useState(0);
  const [instructionText, setInstructionText] = useState('');
  const [quizQuestion, setQuizQuestion] = useState('');
  const [quizAnswer, setQuizAnswer] = useState('');
  const [quizScore, setQuizScore] = useState({ correct: 0, total: 0 });
  const [quizMissesOnQuestion, setQuizMissesOnQuestion] = useState(0);
  const [phase, setPhase] = useState('idle'); // idle | delivering | awaiting_rehearsal | quiz_active
  const [log, setLog] = useState([]);
  const [childInput, setChildInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [lastMissedElements, setLastMissedElements] = useState([]);

  // Real account state, fetched from the server (session cookie -> user).
  const [user, setUser] = useState(null); // null | { email, subscriptionStatus }
  const [authChecked, setAuthChecked] = useState(false);
  const [authView, setAuthView] = useState('none'); // none | login | register
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [billingError, setBillingError] = useState('');
  const [billingLoading, setBillingLoading] = useState(false);

  const [trialActive, setTrialActive] = useState(false);
  const [trialUsed, setTrialUsed] = useState(false);
  const [trialSecondsLeft, setTrialSecondsLeft] = useState(TRIAL_DURATION_SECONDS);
  const [showRegisterPrompt, setShowRegisterPrompt] = useState(false);

  const isSubscribed = user?.subscriptionStatus === 'active';
  const canAccessApp = trialActive || isSubscribed;

  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [listening, setListening] = useState(false);
  const [coachSpeaking, setCoachSpeaking] = useState(false);
  const [ttsSupported, setTtsSupported] = useState(false);
  const [sttSupported, setSttSupported] = useState(false);

  const prevLogLengthRef = useRef(0);
  const recognitionRef = useRef(null);
  const logEndRef = useRef(null);

  // Keep the chat scrolled to the latest message as new lines come in.
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [log, loading]);

  // Feature-detect the Web Speech API on mount (must run client-side only).
  useEffect(() => {
    setTtsSupported(typeof window !== 'undefined' && 'speechSynthesis' in window);
    setSttSupported(
      typeof window !== 'undefined' &&
        Boolean(window.SpeechRecognition || window.webkitSpeechRecognition),
    );
  }, []);

  async function refreshUser() {
    try {
      const res = await fetch('/api/auth/me');
      const data = await res.json();
      setUser(data.user || null);
      return data.user || null;
    } catch {
      return null;
    }
  }

  // On mount: check whether we already have a logged-in session, and if
  // we've just been redirected back from a Stripe Checkout, poll briefly
  // for the webhook to land and flip subscriptionStatus to 'active'.
  useEffect(() => {
    (async () => {
      await refreshUser();
      setAuthChecked(true);

      const params = new URLSearchParams(window.location.search);
      const checkoutResult = params.get('checkout');
      if (checkoutResult) {
        window.history.replaceState({}, '', window.location.pathname);
      }
      if (checkoutResult === 'success') {
        for (let attempt = 0; attempt < 5; attempt++) {
          const latest = await refreshUser();
          if (latest?.subscriptionStatus === 'active') break;
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Trial countdown - ticks once per second whenever a trial is running,
  // continuing across the idle screen and active sessions alike, and cuts
  // access off the instant it reaches zero (even mid-question).
  useEffect(() => {
    if (!trialActive) return;
    if (trialSecondsLeft <= 0) {
      endTrial();
      return;
    }
    const id = setTimeout(() => setTrialSecondsLeft((s) => s - 1), 1000);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trialActive, trialSecondsLeft]);

  function speak(text) {
    if (!voiceEnabled || !ttsSupported) return;

    // Never let the mic pick up the coach's own voice coming out of the
    // speakers - hard-abort (not stop, which would still emit a result)
    // any listening session before the coach starts talking. Without this,
    // the mic can transcribe the coach's own TTS as a "child answer",
    // silently rack up wrong attempts, and drop levels with no real input.
    if (recognitionRef.current) {
      recognitionRef.current.abort();
      recognitionRef.current = null;
      setListening(false);
    }

    const utterance = new window.SpeechSynthesisUtterance(text);
    utterance.onstart = () => setCoachSpeaking(true);
    utterance.onend = () => setCoachSpeaking(false);
    utterance.onerror = () => setCoachSpeaking(false);
    window.speechSynthesis.speak(utterance);
  }

  // Speak every new coach message as it's added, without re-speaking
  // messages that were already in the log (queued in order automatically
  // by speechSynthesis, so it reads out steps in sequence).
  useEffect(() => {
    if (voiceEnabled && ttsSupported) {
      for (let i = prevLogLengthRef.current; i < log.length; i++) {
        if (log[i].from === 'coach' || log[i].from === 'answer') speak(log[i].text);
      }
    }
    prevLogLengthRef.current = log.length;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [log, voiceEnabled, ttsSupported]);

  function addLog(from, text) {
    setLog((prev) => [...prev, { from, text }]);
  }

  // Recognises explicit level-control commands so testing/overriding
  // doesn't require grinding through the normal streak requirement.
  function parseLevelCommand(text) {
    const lower = text.toLowerCase().trim();

    const explicitLevel = lower.match(
      /(?:repeat from|start at|go to|jump to|restart(?: at)?)\s*level\s*(\d{1,2})/,
    );
    if (explicitLevel) {
      const n = parseInt(explicitLevel[1], 10);
      if (n >= 1 && n <= 10) return { type: 'goto', level: n };
    }

    if (/^level\s*(\d{1,2})$/.test(lower)) {
      const n = parseInt(lower.match(/^level\s*(\d{1,2})$/)[1], 10);
      if (n >= 1 && n <= 10) return { type: 'goto', level: n };
    }

    if (/move up|level up|go up|harder|next level/.test(lower)) {
      return { type: 'up' };
    }

    if (/move down|level down|go down|easier|previous level/.test(lower)) {
      return { type: 'down' };
    }

    return null;
  }

  // Recognises clarifying questions/requests ("say it again", "which word
  // was wrong") so they're answered directly instead of being shoved
  // through evaluate as if they were a real rehearsal attempt.
  function parseMetaCommand(text) {
    const lower = text.toLowerCase().trim();

    if (
      /say (it|that) again|repeat (it|that|the instruction)|listen again|one more time|play it again|what was the instruction|what is the instruction|can you repeat|read it again/.test(
        lower,
      )
    ) {
      return 'repeat';
    }

    if (
      /which (word|part|one|step)|what.*(wrong|mistake|miss(ed)?|error)|what did i (get wrong|miss)/.test(
        lower,
      )
    ) {
      return 'mistake';
    }

    return null;
  }

  async function startLevel(targetLevel, avoidText) {
    setLoading(true);
    const body =
      mode === 'quiz'
        ? { topic, level: targetLevel, mode: 'quiz', avoidQuestion: avoidText }
        : { topic, level: targetLevel, mode: 'rehearsal', avoidInstruction: avoidText };

    const res = await fetch('/api/coach/generate-instruction', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    setLoading(false);

    if (data.error) {
      addLog('coach', `Error: ${data.error}`);
      return;
    }

    setLastMissedElements([]);

    if (mode === 'quiz') {
      setQuizQuestion(data.question);
      setQuizAnswer(data.answer);
      setQuizMissesOnQuestion(0);
      setPhase('quiz_active');
      addLog('coach', `Question: ${data.question}`);
      return;
    }

    setChunks(data.chunks);
    setInstructionText(data.instruction_text);
    setChunkIndex(0);

    if (data.chunks.length === 1) {
      // Only one chunk - nothing to wait on, go straight to rehearsal.
      setPhase('awaiting_rehearsal');
      addLog('coach', `Step 1: "${data.chunks[0]}" Now say it back to me!`);
    } else {
      setPhase('delivering');
      addLog('coach', `Step 1: "${data.chunks[0]}"`);
    }
  }

  function handleStart() {
    if (!topic.trim()) return;
    if (!canAccessApp) return;
    setQuizScore({ correct: 0, total: 0 });
    startLevel(level);
  }

  // Shared cleanup for both a normal Exit and a trial cutoff - resets the
  // active session back to the idle screen without touching trial state.
  function resetSession() {
    recognitionRef.current?.stop();
    setListening(false);
    if (ttsSupported) window.speechSynthesis.cancel();
    setCoachSpeaking(false);

    setPhase('idle');
    setTopic('');
    setChunks([]);
    setChunkIndex(0);
    setInstructionText('');
    setQuizQuestion('');
    setQuizAnswer('');
    setQuizMissesOnQuestion(0);
    setLevel(1);
    setStreak(0);
    setAttemptCount(0);
    setLog([]);
    setLastMissedElements([]);
    prevLogLengthRef.current = 0;
  }

  function handleExit() {
    resetSession();
    speak(FAREWELL_TEXT);
  }

  function startTrial() {
    if (trialUsed || trialActive) return;
    setShowRegisterPrompt(false);
    setTrialSecondsLeft(TRIAL_DURATION_SECONDS);
    setTrialActive(true);
    setMode('rehearsal');
  }

  function endTrial() {
    // Hard cutoff, per design: end whatever's happening right now, even
    // mid-question, the instant the trial clock hits zero.
    resetSession();
    setTrialActive(false);
    setTrialUsed(true);
    setShowRegisterPrompt(true);
    speak("Your free trial has ended. I hope you enjoyed it!");
  }

  function openAuth(view) {
    setAuthView(view);
    setAuthEmail('');
    setAuthPassword('');
    setAuthError('');
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    if (!authEmail.trim() || !authPassword) return;

    setAuthSubmitting(true);
    setAuthError('');

    try {
      const res = await fetch(`/api/auth/${authView === 'register' ? 'register' : 'login'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: authEmail.trim(), password: authPassword }),
      });
      const data = await res.json();
      setAuthSubmitting(false);

      if (!res.ok) {
        setAuthError(data.error || 'Something went wrong.');
        return;
      }

      setUser(data.user);
      setAuthView('none');
      setShowRegisterPrompt(false);
    } catch {
      setAuthSubmitting(false);
      setAuthError('Something went wrong - please try again.');
    }
  }

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    setUser(null);
  }

  async function handleSubscribe() {
    setBillingError('');
    setBillingLoading(true);
    try {
      const res = await fetch('/api/billing/checkout', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        setBillingLoading(false);
        setBillingError(data.error || 'Could not start checkout.');
        return;
      }
      window.location.href = data.url;
    } catch {
      setBillingLoading(false);
      setBillingError('Could not start checkout - please try again.');
    }
  }

  async function handleManageBilling() {
    setBillingError('');
    setBillingLoading(true);
    try {
      const res = await fetch('/api/billing/portal', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        setBillingLoading(false);
        setBillingError(data.error || 'Could not open billing portal.');
        return;
      }
      window.location.href = data.url;
    } catch {
      setBillingLoading(false);
      setBillingError('Could not open billing portal - please try again.');
    }
  }

  function startListening() {
    if (!sttSupported || listening || coachSpeaking) return;
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const recognition = new SpeechRecognition();
    recognition.lang = 'en-US';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      const transcript = event.results[0][0].transcript;
      handleSend(transcript);
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => setListening(false);

    recognitionRef.current = recognition;
    setListening(true);
    recognition.start();
  }

  function stopListening() {
    recognitionRef.current?.stop();
    setListening(false);
  }

  async function handleSend(overrideText) {
    const text = (overrideText ?? childInput).trim();
    if (!text) return;

    if (/^(exit|quit|stop|end)$/i.test(text)) {
      setChildInput('');
      handleExit();
      return;
    }

    addLog('child', text);
    setChildInput('');

    const command = parseLevelCommand(text);
    if (command) {
      let newLevel = level;
      if (command.type === 'goto') newLevel = command.level;
      if (command.type === 'up') newLevel = Math.min(10, level + 1);
      if (command.type === 'down') newLevel = Math.max(1, level - 1);

      setLevel(newLevel);
      setStreak(0);
      setAttemptCount(0);
      addLog('coach', `Sure thing! Let's go to level ${newLevel}.`);
      startLevel(newLevel);
      return;
    }

    if (phase !== 'idle') {
      const meta = parseMetaCommand(text);

      if (meta === 'repeat') {
        if (phase === 'delivering') {
          addLog('coach', `Here it is again — Step ${chunkIndex + 1}: "${chunks[chunkIndex]}"`);
        } else if (phase === 'quiz_active') {
          addLog('coach', `Here's the question again: "${quizQuestion}"`);
        } else {
          addLog('coach', `Here's the full instruction again: "${instructionText}"`);
        }
        return;
      }

      if (meta === 'mistake') {
        if (lastMissedElements.length > 0) {
          addLog('coach', `Here's what to fix: ${lastMissedElements.join('; ')}`);
        } else {
          addLog(
            'coach',
            phase === 'quiz_active'
              ? "You haven't answered this one yet - go ahead and give it a try!"
              : "You haven't tried this one yet - go ahead and say it back to me!",
          );
        }
        return;
      }
    }

    if (phase === 'delivering') {
      const nextIndex = chunkIndex + 1;
      setChunkIndex(nextIndex);

      if (nextIndex === chunks.length - 1) {
        // This is the last chunk - deliver it and ask for rehearsal in the
        // same turn, so no extra "ready" step is wasted before the child
        // can give their real answer.
        setPhase('awaiting_rehearsal');
        addLog('coach', `Step ${nextIndex + 1}: "${chunks[nextIndex]}" Now say the whole thing back to me in your own words!`);
      } else {
        addLog('coach', `Step ${nextIndex + 1}: "${chunks[nextIndex]}"`);
      }
      return;
    }

    if (phase === 'awaiting_rehearsal' || phase === 'quiz_active') {
      const isQuiz = phase === 'quiz_active';
      setLoading(true);
      const body = isQuiz
        ? { level, mode: 'quiz', question: quizQuestion, answer: quizAnswer, childResponse: text }
        : { level, mode: 'rehearsal', instructionText, childResponse: text };

      const res = await fetch('/api/coach/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      setLoading(false);

      if (data.error) {
        addLog('coach', `Error: ${data.error}`);
        return;
      }

      addLog('coach', data.feedback);

      if (isQuiz) {
        setQuizScore((prev) => ({
          correct: prev.correct + (data.correct ? 1 : 0),
          total: prev.total + 1,
        }));
      }

      if (data.correct) {
        const newStreak = streak + 1;
        setAttemptCount(0);
        if (newStreak >= 2) {
          const newLevel = level + 1;
          setLevel(newLevel);
          setStreak(0);
          addLog('coach', `Two in a row! Moving up to level ${newLevel}.`);
          startLevel(newLevel);
        } else {
          setStreak(newStreak);
          addLog('coach', `Nice! One more like that at level ${level} to lock it in.`);
          startLevel(level, isQuiz ? quizQuestion : instructionText);
        }
      } else {
        setLastMissedElements(data.missed_elements || []);

        if (isQuiz && quizMissesOnQuestion === 0) {
          // First miss on this question - let them try again on the SAME
          // question before revealing anything or moving on. Explicitly
          // prompt for a retry so the app doesn't just go quiet after the
          // feedback line - the child needs to know they should answer again.
          setQuizMissesOnQuestion(1);
          addLog('coach', 'Have another go - what do you think the answer is?');
          return;
        }

        const newAttempts = attemptCount + 1;

        if (isQuiz) {
          // Second miss on this question in a row - reveal the correct
          // answer (as a distinctly-styled log entry), then move on.
          addLog('answer', `The correct answer was: "${quizAnswer}"`);
        }

        if (newAttempts >= MAX_ATTEMPTS) {
          const newLevel = Math.max(1, level - 1);
          setLevel(newLevel);
          setStreak(0);
          setAttemptCount(0);
          addLog('coach', `Let's try an easier one at level ${newLevel}.`);
          startLevel(newLevel);
        } else {
          setAttemptCount(newAttempts);
          if (isQuiz) {
            startLevel(level, quizQuestion);
          } else {
            // The feedback above may reference "listening again" - always
            // actually re-show the instruction so that's never an empty
            // promise, regardless of how the model phrased its feedback.
            addLog('coach', `Here's the instruction again: "${instructionText}"`);
          }
        }
      }
    }
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-neutral-950 text-neutral-100">
      <aside className="hidden w-80 shrink-0 flex-col overflow-y-auto border-r border-neutral-800 bg-neutral-900 p-5 text-xs leading-relaxed text-neutral-400 md:flex">
        <h2 className="mb-2 text-sm font-semibold text-neutral-200">
          The Neuroscience of the &ldquo;Buffer Overflow&rdquo;
        </h2>
        <p className="mb-3">
          Working memory is managed primarily by the prefrontal cortex—the brain&apos;s executive
          command center. It holds temporary information in mind while manipulating it to complete
          a task.
        </p>
        <ul className="mb-4 list-disc space-y-2 pl-4">
          <li>
            <strong className="text-neutral-300">Limited &ldquo;RAM&rdquo;:</strong> Adults can
            typically hold 4 to 7 &ldquo;chunks&rdquo; of information in working memory at once.
            Young children often hold only 1 to 3 items.
          </li>
          <li>
            <strong className="text-neutral-300">The &ldquo;Drop&rdquo;:</strong> When you give a
            child four sequential requests (&ldquo;Put your shoes on, grab your backpack, turn off
            the light, and meet me in the kitchen&rdquo;), the prefrontal cortex attempts to buffer
            all four tasks simultaneously. Once the limit is reached, older instructions get
            overwritten or completely dropped to make room for incoming audio cues.
          </li>
          <li>
            <strong className="text-neutral-300">Receptive Language Deficit vs. Overload:</strong>{' '}
            If this happens regularly across simple requests, it can also overlap with Receptive
            Language Processing challenges, where the brain struggles to translate spoken sounds
            into actionable meaning quickly enough.
          </li>
        </ul>

        <h2 className="mb-2 text-sm font-semibold text-neutral-200">Proposed Solution</h2>
        <h3 className="mb-2 text-xs font-semibold text-neutral-300">
          How the Brain Builds New Pathways (Neuroplasticity)
        </h3>
        <p className="mb-3">
          The brain expands its capacity and efficiency through neuroplasticity—the physical
          restructuring of neural connections. Building stronger pathways for processing
          instructions relies on three core mechanisms:
        </p>
        <ol className="list-decimal space-y-2 pl-4">
          <li>
            <strong className="text-neutral-300">Myelination (Speeding Up the Circuit)</strong>
            <p className="mt-1">
              When a child repeats a routine over and over, the axons connecting the neurons fire
              in sequence. Glial cells coat these pathways with myelin—an insulating fatty layer.
              Myelination speeds up signal transmission by up to 100 times, turning a high-effort
              task into automatic processing.
            </p>
          </li>
        </ol>
      </aside>

      <main className="flex flex-1 flex-col overflow-hidden">
      <header className="flex shrink-0 items-center justify-between border-b border-neutral-800 px-6 py-3">
        <div className="flex items-center gap-2">
          <CortexiumLogo />
          <span className="text-sm font-semibold tracking-tight text-neutral-100">
            Cortexium<span className="text-neutral-500">.ai</span>
          </span>
        </div>
        <div className="flex items-center gap-3 text-xs text-neutral-500">
          {trialActive && (
            <span className="rounded-full border border-amber-700/50 bg-amber-500/10 px-2.5 py-1 font-medium text-amber-400">
              Trial · {formatTrialTime(trialSecondsLeft)}
            </span>
          )}
          {phase !== 'idle' && (
            <div className="flex items-center gap-4">
              <span>Level {level}</span>
              <span>Streak {streak}</span>
              {mode === 'quiz' ? (
                <span>Score {quizScore.correct}/{quizScore.total}</span>
              ) : (
                <span>Attempts {attemptCount}</span>
              )}
            </div>
          )}

          {authChecked && (
            <div className="flex items-center gap-2 border-l border-neutral-800 pl-3">
              {!user ? (
                <>
                  <button
                    onClick={() => openAuth('login')}
                    className="text-neutral-400 transition hover:text-neutral-200"
                  >
                    Log in
                  </button>
                  <button
                    onClick={() => openAuth('register')}
                    className="rounded-full bg-neutral-100 px-3 py-1 font-medium text-neutral-900 transition hover:bg-white"
                  >
                    Register
                  </button>
                </>
              ) : (
                <>
                  <span className="text-neutral-400">{user.email}</span>
                  {isSubscribed ? (
                    <button
                      onClick={handleManageBilling}
                      disabled={billingLoading}
                      className="rounded-full border border-neutral-700 px-3 py-1 text-neutral-300 transition hover:bg-neutral-800 disabled:opacity-50"
                    >
                      Manage billing
                    </button>
                  ) : (
                    <button
                      onClick={handleSubscribe}
                      disabled={billingLoading}
                      className="rounded-full bg-neutral-100 px-3 py-1 font-medium text-neutral-900 transition hover:bg-white disabled:opacity-50"
                    >
                      Subscribe A$10/mo
                    </button>
                  )}
                  <button
                    onClick={handleLogout}
                    className="text-neutral-500 transition hover:text-neutral-300"
                  >
                    Log out
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </header>

      {billingError && (
        <div className="shrink-0 border-b border-red-900/50 bg-red-950/40 px-6 py-2 text-center text-xs text-red-300">
          {billingError}
        </div>
      )}

      {authView !== 'none' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4">
          <div className="w-full max-w-sm rounded-2xl border border-neutral-700 bg-neutral-900 p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-neutral-100">
                {authView === 'register' ? 'Create your account' : 'Log in'}
              </h2>
              <button
                onClick={() => setAuthView('none')}
                className="text-neutral-500 transition hover:text-neutral-300"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleAuthSubmit} className="flex flex-col gap-3">
              <input
                type="email"
                required
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                placeholder="Email address"
                autoComplete="email"
                className="rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-sm text-neutral-100 placeholder-neutral-500 outline-none focus:border-neutral-500"
              />
              <input
                type="password"
                required
                minLength={8}
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                placeholder="Password (min. 8 characters)"
                autoComplete={authView === 'register' ? 'new-password' : 'current-password'}
                className="rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-sm text-neutral-100 placeholder-neutral-500 outline-none focus:border-neutral-500"
              />

              {authError && <p className="text-xs text-red-400">{authError}</p>}

              <button
                type="submit"
                disabled={authSubmitting}
                className="mt-1 rounded-full bg-neutral-100 px-4 py-2 text-sm font-medium text-neutral-900 transition hover:bg-white disabled:opacity-50"
              >
                {authSubmitting
                  ? 'Please wait...'
                  : authView === 'register'
                    ? 'Create account'
                    : 'Log in'}
              </button>
            </form>

            <button
              onClick={() => openAuth(authView === 'register' ? 'login' : 'register')}
              className="mt-3 w-full text-center text-xs text-neutral-500 transition hover:text-neutral-300"
            >
              {authView === 'register'
                ? 'Already have an account? Log in'
                : "Need an account? Register"}
            </button>
          </div>
        </div>
      )}

      {phase === 'idle' ? (
        <div className="flex flex-1 flex-col items-center justify-center px-4">
          {showRegisterPrompt ? (
            <div className="flex w-full max-w-sm flex-col items-center gap-4 rounded-2xl border border-neutral-700 bg-neutral-900 p-6 text-center shadow-lg">
              <p className="text-sm text-neutral-200">
                Your free trial has ended. Hope you enjoyed it! Register and subscribe (A$10/month)
                for full access to Rehearsal and Quiz.
              </p>
              <div className="flex gap-2">
                <button
                  onClick={() => {
                    setShowRegisterPrompt(false);
                    openAuth('register');
                  }}
                  className="rounded-full bg-neutral-100 px-4 py-1.5 text-sm font-medium text-neutral-900 transition hover:bg-white"
                >
                  Register now
                </button>
                <button
                  onClick={() => setShowRegisterPrompt(false)}
                  className="rounded-full border border-neutral-700 px-4 py-1.5 text-sm text-neutral-400 transition hover:bg-neutral-800"
                >
                  Maybe later
                </button>
              </div>
            </div>
          ) : (
            <>
              <h1 className="mb-2 text-3xl font-semibold text-neutral-100">Comprehension Coach</h1>
              <p className="mb-6 max-w-md text-center text-neutral-400">
                What should the coach teach today?
              </p>

              <div className="mb-2 flex gap-1 rounded-full border border-neutral-700 bg-neutral-900 p-1">
                <button
                  onClick={() => canAccessApp && setMode('rehearsal')}
                  disabled={!canAccessApp}
                  className={`rounded-full px-4 py-1.5 text-sm transition ${
                    !canAccessApp
                      ? 'cursor-not-allowed text-neutral-600'
                      : mode === 'rehearsal'
                        ? 'bg-neutral-100 text-neutral-900'
                        : 'text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  {!canAccessApp && '🔒 '}Rehearsal
                </button>
                <button
                  onClick={() => canAccessApp && setMode('quiz')}
                  disabled={!canAccessApp}
                  className={`rounded-full px-4 py-1.5 text-sm transition ${
                    !canAccessApp
                      ? 'cursor-not-allowed text-neutral-600'
                      : mode === 'quiz'
                        ? 'bg-neutral-100 text-neutral-900'
                        : 'text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  {!canAccessApp && '🔒 '}Quiz
                </button>
                <button
                  onClick={startTrial}
                  disabled={trialActive || trialUsed}
                  className={`rounded-full px-4 py-1.5 text-sm font-medium transition ${
                    trialActive
                      ? 'bg-amber-500/20 text-amber-400'
                      : trialUsed
                        ? 'cursor-not-allowed text-neutral-600'
                        : 'bg-neutral-100 text-neutral-900 hover:bg-white'
                  }`}
                >
                  {trialActive
                    ? `Trial · ${formatTrialTime(trialSecondsLeft)}`
                    : trialUsed
                      ? 'Trial used'
                      : `Free Trial (${formatTrialTime(TRIAL_DURATION_SECONDS)})`}
                </button>
              </div>

              {!canAccessApp && (
                <p className="mb-4 max-w-sm text-center text-xs text-neutral-500">
                  Rehearsal and Quiz require an active subscription.{' '}
                  {user
                    ? 'Subscribe above to unlock full access.'
                    : trialUsed
                      ? 'Register and subscribe to keep going.'
                      : 'Start a free trial to explore the coach first, or register above.'}
                </p>
              )}

              <div className="flex w-full max-w-xl items-center gap-2 rounded-full border border-neutral-700 bg-neutral-900 px-5 py-3 shadow-lg">
                <input
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleStart()}
                  placeholder="Select the topic you would like to rehearse or be quizzed on"
                  disabled={!canAccessApp}
                  className="flex-1 bg-transparent text-neutral-100 placeholder-neutral-500 outline-none disabled:opacity-50"
                />
                <button
                  onClick={handleStart}
                  disabled={!topic.trim() || !canAccessApp}
                  className="rounded-full bg-neutral-100 px-4 py-1.5 text-sm font-medium text-neutral-900 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Start
                </button>
              </div>
            </>
          )}
        </div>
      ) : (
        <>
          <div className="flex-1 overflow-y-auto px-4 py-6">
            <div className="mx-auto flex max-w-2xl flex-col gap-4">
              {log.map((entry, i) => {
                if (entry.from === 'answer') {
                  return (
                    <div key={i} className="max-w-[85%] text-[15px] font-medium leading-relaxed text-amber-400">
                      <span className="mb-1 block text-xs font-medium text-amber-600">Answer</span>
                      {entry.text}
                    </div>
                  );
                }
                if (entry.from === 'coach') {
                  return (
                    <div key={i} className="max-w-[85%] text-[15px] leading-relaxed text-neutral-100">
                      <span className="mb-1 block text-xs font-medium text-neutral-500">Coach</span>
                      {entry.text}
                    </div>
                  );
                }
                return (
                  <div key={i} className="flex justify-end">
                    <div className="max-w-[75%] rounded-2xl bg-neutral-800 px-4 py-2 text-[15px] leading-relaxed text-neutral-100">
                      {entry.text}
                    </div>
                  </div>
                );
              })}
              {loading && (
                <div className="text-[15px] italic text-neutral-500">Coach is thinking...</div>
              )}
              <div ref={logEndRef} />
            </div>
          </div>

          <div className="shrink-0 border-t border-neutral-800 bg-neutral-950 px-4 py-4">
            <div className="mx-auto flex max-w-2xl flex-col gap-2">
              <div className="flex items-center gap-2 rounded-3xl border border-neutral-700 bg-neutral-900 px-4 py-2.5 shadow-lg">
                <input
                  value={childInput}
                  onChange={(e) => setChildInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleSend()}
                  placeholder={
                    listening
                      ? 'Listening...'
                      : phase === 'quiz_active'
                        ? 'Type your answer'
                        : "Type 'ready' or repeat the instruction back"
                  }
                  disabled={listening}
                  className="flex-1 bg-transparent text-neutral-100 placeholder-neutral-500 outline-none disabled:opacity-50"
                />
                {sttSupported && (
                  <button
                    onClick={listening ? stopListening : startListening}
                    disabled={!listening && coachSpeaking}
                    title={coachSpeaking ? 'Coach is talking…' : listening ? 'Stop listening' : 'Speak your answer'}
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-base transition disabled:opacity-40 ${
                      listening ? 'bg-red-600 text-white' : 'bg-neutral-800 text-neutral-300 hover:bg-neutral-700'
                    }`}
                  >
                    🎤
                  </button>
                )}
                <button
                  onClick={() => handleSend()}
                  disabled={listening}
                  title="Send"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-neutral-100 text-neutral-900 transition hover:bg-white disabled:opacity-40"
                >
                  ➤
                </button>
                <button
                  onClick={handleExit}
                  title="Exit"
                  className="shrink-0 rounded-full border border-neutral-700 px-3 py-1.5 text-xs text-neutral-400 transition hover:bg-neutral-800"
                >
                  Exit
                </button>
              </div>

              <div className="flex items-center justify-between px-2 text-xs text-neutral-500">
                {ttsSupported ? (
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={voiceEnabled}
                      onChange={(e) => {
                        setVoiceEnabled(e.target.checked);
                        if (!e.target.checked) window.speechSynthesis.cancel();
                      }}
                    />
                    Coach speaks aloud
                  </label>
                ) : (
                  <span />
                )}
                {!sttSupported && <span>Voice input not supported here - try Chrome/Edge.</span>}
              </div>
            </div>
          </div>
        </>
      )}
      </main>
    </div>
  );
}
