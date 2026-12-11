import { Mic, Square } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { toast } from './rare/Toast.tsx';
import { useMicrophone, VoiceBeam } from 'voice-glow';
import { useApp } from '../lib/store.ts';

/** 16 kHz mono 16-bit WAV as base64: what llama-server's input_audio takes. */
export async function toWavBase64(blob: Blob): Promise<string> {
  const ac = new AudioContext();
  const src = await ac.decodeAudioData(await blob.arrayBuffer());
  void ac.close();
  const rate = 16000;
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(src.duration * rate)), rate);
  const node = off.createBufferSource();
  node.buffer = src;
  node.connect(off.destination);
  node.start();
  const pcm = (await off.startRendering()).getChannelData(0);
  const v = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const tag = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  tag(0, 'RIFF');
  v.setUint32(4, 36 + pcm.length * 2, true);
  tag(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  tag(36, 'data');
  v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true);
  const bytes = new Uint8Array(v.buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export type Dictation = ReturnType<typeof useDictation>;

/** Click to record, click again to stop; the transcript goes to onText. Audio stays on this machine. */
export function useDictation(onText: (text: string) => void) {
  const api = useApp((s) => s.api);
  const mic = useMicrophone();
  const rec = useRef<MediaRecorder | null>(null);
  const cb = useRef(onText);
  cb.current = onText;
  const [state, setState] = useState<'idle' | 'recording' | 'processing'>('idle');

  const start = async () => {
    // Browsers only expose the mic on https or localhost; opening Insula by LAN IP hides it.
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      return void toast.error('This browser blocks the microphone here. Open Insula at http://localhost to dictate.');
    }
    const stream = await mic.start();
    if (!stream) return void toast.error('Insula needs the microphone. Allow it in the browser and try again.');
    const chunks: Blob[] = [];
    const r = new MediaRecorder(stream);
    r.ondataavailable = (e) => chunks.push(e.data);
    r.onstop = async () => {
      mic.stop();
      setState('processing');
      try {
        const { text } = await api!.transcribe(await toWavBase64(new Blob(chunks, { type: r.mimeType })));
        if (text) cb.current(text);
        else toast('No speech heard.');
      } catch (e) {
        toast.error((e as Error).message);
      } finally {
        setState('idle');
      }
    };
    r.start();
    // ponytail: hard cap keeps a forgotten mic inside the model's 8k context (~5 min of audio).
    const cap = setTimeout(() => r.state === 'recording' && r.stop(), 5 * 60_000);
    r.addEventListener('stop', () => clearTimeout(cap));
    rec.current = r;
    setState('recording');
  };

  return {
    state,
    stream: mic.stream,
    toggle: () => {
      if (state === 'recording') rec.current?.stop();
      else if (state === 'idle') void start();
    },
  };
}

export function MicButton({ d }: { d: Dictation }) {
  const rec = d.state === 'recording';
  return (
    <button
      type="button"
      className="btn btn-ghost h-9 w-9 flex-none rounded-full p-0 text-steel hover:text-white disabled:opacity-50"
      onClick={d.toggle}
      disabled={d.state === 'processing'}
      aria-pressed={rec}
      aria-label={rec ? 'Stop and transcribe' : d.state === 'processing' ? 'Transcribing' : 'Dictate'}
      title={rec ? 'Stop and transcribe' : 'Dictate'}
    >
      {rec ? <Square size={12} fill="currentColor" className="text-signal-orange" /> : <Mic size={16} strokeWidth={1.8} />}
    </button>
  );
}

/** Voice Glow (libraries.dev) along the bottom of the prompt box: follows the mic while recording, idles while transcribing (its processing state is Pro-only). */
export function VoiceGlow({ d, className, children }: { d: Dictation; className?: string; children: ReactNode }) {
  const theme = useApp((s) => s.theme);
  return (
    <VoiceBeam stream={d.state === 'recording' ? d.stream : null} active={d.state !== 'idle'} colorVariant="sunset" theme={theme} className={className}>
      {children}
    </VoiceBeam>
  );
}
