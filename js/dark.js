// dark.js: what the night screen says, kept apart from the page so the tests can check the wording without a recording.
// The screen itself (markup, timers, the hold to stop) is in app.js: showDark, updateDark, setupDark.

import { modelBoostDb } from './dsp.js';

/** The bedtime mic check shows for this long after the start. */
export const MIC_CHECK_SEC = 600;

/**
 * Plain words for why recording has stopped, and what to do about it. The reasons are the ones recorder.js passes
 * to openGap(). The recorder heals most of these by itself while bedside is on screen (see Recorder.heal), so the
 * advice says so. While the phone holds the sound (an alarm, a call) it waits rather than take it back, so the words
 * say that too, and Start again (canStartAgain) takes it back at once.
 */
export function gapWords(reason) {
  const r = String(reason || '');
  if (r === 'mic muted') return { head: 'The microphone went silent.', tip: 'An alarm, a call or Siri may be using it. bedside waits for the phone to let go, so an alarm can ring, then starts again. Or tap Start again.' };
  if (r === 'mic stopped') return { head: 'The microphone was switched off.', tip: 'bedside keeps asking for it again by itself.' };
  if (r === 'screen hidden') return { head: 'bedside was off screen.', tip: 'Keep it open on screen tonight. It starts again by itself.' };
  if (r.startsWith('audio ') && r !== 'audio stalled') return { head: 'The phone paused the sound.', tip: 'Often an alarm, a call or Siri. bedside waits until that’s over, so an alarm can ring, then starts again. Or tap Start again.' };
  return { head: 'No sound is coming in.', tip: 'bedside tries to start again by itself. If it hasn’t in a few minutes, hold to stop, then start again.' };
}

/** Start again is offered while recording has stopped for any reason but bedside being off screen (it can't be tapped then). */
export const canStartAgain = (st) => !!st.gapOpen && st.gapReason !== 'screen hidden';

/** The sound's recent events as lines like "07:00:01 mic muted by the phone", oldest first. */
export function trailLines(trail) {
  const p = (n) => String(n).padStart(2, '0');
  return (trail || []).map((e) => { const d = new Date(e.t); return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ${e.what}`; });
}

/** Everything wrong right now, most serious first: not recording, then an error, then a screen that may lock. Empty when all is well. */
export function nightProblems(st, error) {
  const out = [];
  if (st.gapOpen) out.push(gapWords(st.gapReason));
  if (error) out.push({ head: 'Something went wrong.', tip: String(error) });
  if (!st.wakeLock) out.push({ head: 'The screen may lock.', tip: 'Keep bedside open and set Auto-Lock to Never tonight.' });
  return out;
}

/**
 * The level (dBFS) at which the model hears well: where the boosted model input reaches -50 dBFS. In the 12/10 bench
 * the model caught about half of the snoring clips at that input level, and most of them 10 dB above it. It uses the
 * boost the room's floor calls for, not the last window's (a loud moment lowers that one), so the mark stays put.
 */
export function needDb(floor) {
  return -50 - (Number.isFinite(floor) ? modelBoostDb(floor) : 0);
}

/** Where a level sits on the bar, which runs from -100 to -20 dBFS, as a CSS percentage. */
export function barPos(db) {
  const lo = -100, hi = -20;
  return Math.max(0, Math.min(100, ((db - lo) / (hi - lo)) * 100)) + '%';
}

/** A small step for the dim clock, once a minute, so the same pixels aren't lit all night: up to 10 px either side, 0–16 px down. */
export function driftStep(rand = Math.random) {
  return { x: Math.round((rand() * 2 - 1) * 10), y: Math.round(rand() * 16) };
}
