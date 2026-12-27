"""Caption timing: sentence boundaries found from pauses in synthetic speech, plus the no-pause fallback."""
import array
import io
import json
import math
import pathlib
import random
import re
import sys
import tempfile
import unittest
import wave

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "jarvis"))
import speak  # noqa: E402

RATE = 16000
SENT_SPLIT = re.compile(r'(?<=[.!?])\s+(?=[A-Z"\'(])')


def tone(seconds, phase):
    """A crude voiced sound that never falls silent (syllable-like loudness changes)."""
    out = array.array("h")
    for i in range(int(seconds * RATE)):
        t = i / RATE
        env = .55 + .45 * math.sin(2 * math.pi * 3.0 * t) ** 2
        s = 0.0
        for k in range(1, 12):
            phase[k] += 2 * math.pi * 120 * k / RATE
            s += math.sin(phase[k]) / k ** .6
        out.append(int(max(-1, min(1, s * .3 * env)) * 12000))
    return out


def render(text, rng):
    """Speech-like audio: 0.45 s between sentences, 0.15 s at commas, tiny gaps between some words.
    Returns (path-free wav bytes, [(sentence_start, sentence_end)] in seconds)."""
    phase = [0.0] * 40
    samples = array.array("h", [0] * int(.12 * RATE))
    truth = []
    sents = SENT_SPLIT.split(text.strip())
    for si, sent in enumerate(sents):
        start = len(samples) / RATE
        pieces = re.split(r"(?<=,)\s+", sent)
        for pi, piece in enumerate(pieces):
            words = piece.split()
            for wi, w in enumerate(words):
                samples.extend(tone(len(w) * .05 + .03, phase))
                if wi < len(words) - 1 and rng.random() < .5:
                    samples.extend([0] * int(.09 * RATE))
            if pi < len(pieces) - 1:
                samples.extend([0] * int(.15 * RATE))
        truth.append((start, len(samples) / RATE))
        if si < len(sents) - 1:
            samples.extend([0] * int(.45 * RATE))
    samples.extend([0] * int(.25 * RATE))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(RATE)
        w.writeframes(samples.tobytes())
    return buf.getvalue(), truth


PARAGRAPHS = [
    "Good morning. Here is your brief for Saturday, 12 December.",
    "Weather. Today in Hyderabad, expect partly cloudy skies, with a high of 29 degrees and a low of 17. No rain is expected. Sunrise is at 6:32 AM.",
    "World. Regional leaders met to discuss a shared energy framework, and markets were calm. Forecasters expect a mild start to the new year.",
]


class TimelineTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = pathlib.Path(self.tmp.name)
        speak.OUT = self.dir
        self.addCleanup(self.tmp.cleanup)

    def test_sentence_times_follow_the_audio(self):
        rng = random.Random(11)
        parts, truths = [], []
        for i, text in enumerate(PARAGRAPHS):
            wav, truth = render(text, rng)
            p = self.dir / f"{i}.wav"; p.write_bytes(wav); parts.append(p); truths.append(truth)
        final = self.dir / "final.wav"; final.write_bytes(b"x" * 1234)
        speak.build_timeline(PARAGRAPHS, parts, final)
        tl = json.loads((self.dir / "latest.timeline.json").read_text())

        self.assertEqual([s["kind"] for s in tl["segments"]], ["greeting", "weather", "world"])
        self.assertEqual(tl["wavBytes"], 1234)
        cues, ci, worst = tl["cues"], 0, 0.0
        for text, seg, truth in zip(PARAGRAPHS, tl["segments"], truths):
            for (ts, te), sent in zip(truth, SENT_SPLIT.split(text.strip())):
                first, remaining = None, len(sent.replace(" ", ""))
                while remaining > 0:                    # consume cues until this sentence's text is covered
                    c = cues[ci]; ci += 1
                    first = c["start"] if first is None else first
                    last = c["end"]
                    remaining -= len(c["text"].replace(" ", ""))
                worst = max(worst, abs(first - (seg["start"] + ts)), abs(last - (seg["start"] + te)))
        self.assertLess(worst, 0.3, f"worst caption error {worst * 1000:.0f} ms")

    def test_fallback_without_pauses_is_monotonic_and_covers_the_clip(self):
        text = "Good news first. The markets rose, led by chipmakers, on strong earnings. Oil prices fell slightly."
        for env in (None, [500.0] * 1000):
            cues = speak._paragraph_cues(text, 10.0, env)
            self.assertEqual(len(cues), 3)
            self.assertAlmostEqual(cues[0]["start"], 0.0, places=2)
            self.assertAlmostEqual(cues[-1]["end"], 10.0, places=2)
            for a, b in zip(cues, cues[1:]):
                self.assertLessEqual(a["end"], b["start"] + 1e-6)

    def test_long_sentences_are_split_into_caption_sized_pieces(self):
        long = "This is a deliberately long sentence, with several clauses separated by commas, so that it needs to be split into smaller caption lines for reading."
        pieces = speak._chunks(long)
        self.assertGreater(len(pieces), 1)
        self.assertTrue(all(len(p) <= 120 for p in pieces))
        self.assertEqual(" ".join(pieces), long)


if __name__ == "__main__":
    unittest.main()
