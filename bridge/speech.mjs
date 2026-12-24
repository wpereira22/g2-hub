// Speech to text: one clip in, words out, through a whisper.cpp server (its /inference endpoint).
// It also keeps count of clips that failed in a row and writes that count to a small file, so the watchdog can tell a
// speech server that is up but broken (a GPU reset does this: it still answers, every answer is an error) from one that is
// fine. The file holds numbers, times and the kind of error. Never a word of what was said.
import { mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const SAMPLE_RATE = 16000;
export const HEALTH_FILE = process.env.G2_SPEECH_HEALTH_FILE || join(homedir(), '.config/g2-dashboard/speech-health.json');

/** 16 kHz mono 16-bit samples -> a WAV file. */
export function pcmToWav(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SAMPLE_RATE, 24); h.writeUInt32LE(SAMPLE_RATE * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
export function cleanTranscript(s) {
  return String(s || '')
    .replace(/\[[^\]]*\]/g, ' ') // [BLANK_AUDIO], [Music], ...
    .replace(/\([^)]*\)/g, ' ') // (wind blowing)
    .replace(/\*[^*]*\*/g, ' ') // *laughs*
    .replace(/\s+/g, ' ')
    .trim();
}

/** Send one clip. Throws unless the server really transcribed it: an {"error": ...} body counts as a failure even when it
 *  arrives with HTTP 200, otherwise a broken server looks exactly like silence. */
export async function sendClip(url, pcm, { timeoutMs = 30000 } = {}) {
  const fd = new FormData();
  fd.append('file', new Blob([pcmToWav(pcm)], { type: 'audio/wav' }), 'audio.wav');
  fd.append('response_format', 'json');
  fd.append('temperature', '0.0');
  const res = await fetch(url, { method: 'POST', body: fd, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new Error(`whisper HTTP ${res.status}`); }
  let j; try { j = await res.json(); } catch { throw new Error('whisper sent no JSON'); }
  if (j?.error) throw new Error('whisper could not process the clip');
  if (typeof j?.text !== 'string') throw new Error('whisper sent no text');
  return j.text;
}

export function createSpeech({ url, healthFile = HEALTH_FILE, timeoutMs = 30000, now = Date.now }) {
  let fails = 0, lastOkAt = 0;
  const note = (why) => { // best effort: the glasses must keep working when the disk does not
    try {
      mkdirSync(dirname(healthFile), { recursive: true, mode: 0o700 });
      const tmp = `${healthFile}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ fails, lastFailAt: why ? now() : 0, lastOkAt, why: why || '' }), { mode: 0o600 });
      renameSync(tmp, healthFile);
    } catch {}
  };
  return {
    async transcribe(pcm) {
      try {
        const text = cleanTranscript(await sendClip(url, pcm, { timeoutMs }));
        lastOkAt = now();
        if (fails) { fails = 0; note(''); } // written only when something changed, not for every clip
        return text;
      } catch (e) { fails += 1; note(String(e.name === 'TimeoutError' ? 'timed out' : e.message).slice(0, 80)); throw e; }
    },
    status: () => ({ fails, lastOkAt }),
  };
}
