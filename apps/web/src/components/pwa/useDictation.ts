'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

// Web Speech API (SpeechRecognition / webkitSpeechRecognition). Not in every TypeScript DOM lib, so declared here.
interface SpeechResultLike { isFinal: boolean; 0: { transcript: string } ; length: number }
interface SpeechEventLike { resultIndex: number; results: ArrayLike<SpeechResultLike> }
interface SpeechErrorLike { error: string }
interface RecognitionLike {
  lang: string; continuous: boolean; interimResults: boolean; maxAlternatives: number;
  onresult: ((e: SpeechEventLike) => void) | null;
  onerror: ((e: SpeechErrorLike) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
}
type RecognitionCtor = new () => RecognitionLike;

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** Explains a recognition error in plain words. Returns null for errors that need no message. */
export function dictationErrorMessage(code: string): string | null {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone access was blocked. Allow the microphone for this site in your browser settings, then try again.';
    case 'audio-capture':
      return 'No microphone was found. Connect one, then try again.';
    case 'network':
      return 'Dictation needs a network connection. Check your connection and try again.';
    case 'language-not-supported':
      return 'Dictation does not support this language in this browser.';
    case 'no-speech':
    case 'aborted':
      return null;
    default:
      return 'Dictation stopped unexpectedly. Try again.';
  }
}

export interface Dictation {
  /** False when the browser has no Speech API (the mic button is then hidden). */
  supported: boolean;
  listening: boolean;
  /** Text recognised so far in the current utterance, not yet final. */
  interim: string;
  start(): void;
  stop(): void;
}

/**
 * Dictation for a text field. Final phrases are passed to onFinal; interim text is exposed for display.
 * Supported is detected after mount, so server and client markup match.
 */
export function useDictation(onFinal: (text: string) => void): Dictation {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const recRef = useRef<RecognitionLike | null>(null);
  const onFinalRef = useRef(onFinal);
  onFinalRef.current = onFinal;

  useEffect(() => {
    setSupported(recognitionCtor() !== null);
    return () => {
      recRef.current?.abort();
      recRef.current = null;
    };
  }, []);

  const start = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor || recRef.current) return;
    const rec = new Ctor();
    rec.lang = typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      let pending = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]!;
        const text = r[0]?.transcript ?? '';
        if (r.isFinal) onFinalRef.current(text.trim());
        else pending += text;
      }
      setInterim(pending.trim());
    };
    rec.onerror = (e) => {
      const message = dictationErrorMessage(e.error);
      if (message) toast.error(message);
    };
    rec.onend = () => {
      recRef.current = null;
      setListening(false);
      setInterim('');
    };
    recRef.current = rec;
    setListening(true);
    try {
      rec.start();
    } catch {
      recRef.current = null;
      setListening(false);
      toast.error('Dictation could not start. Try again.');
    }
  }, []);

  const stop = useCallback(() => {
    recRef.current?.stop();
  }, []);

  return { supported, listening, interim, start, stop };
}
